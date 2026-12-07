import { Sfx } from '../audio/sfx'
import type { Backend } from '../render/renderer'
import { decodeAngles, Input, lockPointer } from './input'
import { decodeEvents, layout } from './layout'
import type { GameEvent, GameView, Vec3 } from './layout'
import { hintIds, saveSettings } from './settings'
import type { HintId, Settings } from './settings'
import { params } from './sim'
import type { LocalSim } from './sim'

declare global {
  interface Window {
    __tcStrike?: { tick: number; backend: Backend; phase: string }
  }
}

export type Panel = 'none' | 'buy' | 'settings'
export interface Echo { position: Vec3; at: number; enemy: boolean }
export type Aim = Input['aim'] & { swayX: number; swayY: number; fire: boolean }

const localSlot = 0
const tickMs = 1000 / params.tickRate
const maxSteps = 4
const phaseNames = Object.keys(layout.phase)
const { eventKind: kinds, playerFlags: flags } = layout
const difficultyIndex = (settings: Settings) => ['easy', 'normal', 'hard'].indexOf(settings.botDifficulty)
const botSlots = [1, 2, 3, 4, 5]

type Draw = (view: GameView, aim: Aim, events: GameEvent[], echoes: Echo[], hint: HintId | undefined, now: number) => void

export function cameraPlayer(view: GameView) {
  const slot = view.view.spectateSlot === layout.none ? view.header.localSlot : view.view.spectateSlot
  return view.players.find((player) => player.slot === slot)
}

export function noiseRadius(event: GameEvent) {
  switch (event.kind) {
    case kinds.shot: return params.weapons[event.arg]?.noiseRadius ?? 0
    case kinds.footstep: return params.noise.footstepRadius
    case kinds.land: return params.noise.landRadius
    case kinds.reloadStart: return params.noise.reloadRadius
    case kinds.plantStart:
    case kinds.defuseStart: return params.noise.interactRadius
    default: return 0
  }
}

export class Session {
  private readonly input: Input
  private readonly worker: Worker
  private readonly audio: Sfx
  private readonly listeners = new AbortController()
  private readonly packet = new Uint8Array(4 + layout.input.size)
  private readonly cmd = this.packet.subarray(4)
  private readonly events: GameEvent[] = []
  private echoes: Echo[] = []
  private time = performance.now()
  private accumulated = 0
  private animation = 0
  private tick = 0
  private seq = 0
  private started = false
  private phase: number = layout.phase.buy
  private panel: Panel = 'none'
  private hint?: HintId
  private scoreboard = false

  constructor(private readonly sim: LocalSim, private readonly canvas: HTMLCanvasElement, private readonly settings: Settings,
    backend: Backend, draw: Draw, onLock: (locked: boolean) => void, private readonly onPanel: (panel: Panel) => void,
    private readonly onScoreboard: (open: boolean) => void, onFatal: (error: unknown) => void) {
    const game = sim.game
    const difficulty = difficultyIndex(settings)
    if (!game.set_solo(true) || !game.set_slot(localSlot, layout.team.atk, 1, difficulty) ||
        !botSlots.every((slot) => game.set_slot(slot, slot < 3 ? layout.team.atk : layout.team.def, 2, difficulty))) {
      throw new Error('Failed to create the 3v3 roster')
    }
    this.packet.set([layout.types.input, layout.proto, 1, 0])
    window.__tcStrike = { tick: 0, backend, phase: 'buy' }
    this.audio = new Sfx(settings, (from, to) => game.los(...from, ...to))
    this.input = new Input(canvas, settings, (locked) => {
      if (locked) {
        this.started = true
        this.setPanel('none')
      } else {
        this.setScoreboard(false)
        if (this.started && this.panel === 'none') this.setPanel('settings')
      }
      onLock(locked)
    }, (event) => this.routeKey(event))
    const { signal } = this.listeners
    document.addEventListener('keyup', (event) => {
      if (event.code === settings.keys.scoreboard) {
        event.preventDefault()
        this.setScoreboard(false)
      }
    }, { signal })
    window.addEventListener('blur', () => this.setScoreboard(false), { signal })
    this.worker = new Worker(new URL('./pulse.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = () => {
      try {
        this.pulse(performance.now())
      } catch (error) {
        onFatal(error)
      }
    }
    this.worker.onerror = (error) => onFatal(error.message)
    const frame = (now: number) => {
      try {
        const rate = this.rate()
        const view = sim.readView(localSlot, (this.accumulated * rate) / tickMs)
        const local = view.players.find((player) => player.slot === localSlot)
        const player = cameraPlayer(view)
        this.input.scoped = !!(local && local.flags & flags.scoped)
        if (local) this.input.setWeapon(local.weaponId)
        const aim = { ...this.input.aim, swayX: this.input.mouseSway.x, swayY: this.input.mouseSway.y, fire: this.input.firing }
        this.input.mouseSway.x = this.input.mouseSway.y = 0
        if (this.started && player) {
          const yaw = view.view.spectateSlot === layout.none ? aim.yaw : decodeAngles(player.yaw, player.pitch).yaw
          const ear: Vec3 = [player.position[0], player.position[1] + view.view.eyeHeight, player.position[2]]
          this.updateEchoes(view, player, now)
          this.audio.frame(view, this.events, ear, yaw)
        }
        draw(view, aim, this.events, this.echoes, this.hint, now)
        this.events.length = 0
        this.animation = requestAnimationFrame(frame)
      } catch (error) {
        onFatal(error)
      }
    }
    this.animation = requestAnimationFrame(frame)
  }

  lock() {
    void this.audio.resume()
    return lockPointer(this.canvas)
  }

  buy(item: number) { return this.purchase(1, item) }
  autoBuy() { return this.purchase(3, 0) }

  updateSettings() {
    const difficulty = difficultyIndex(this.settings)
    if (this.panel === 'settings') this.setScoreboard(false)
    const view = this.sim.readView(localSlot, 1)
    for (const player of view.players) {
      if (player.flags & flags.bot) {
        this.sim.game.set_slot(player.slot, Number(Boolean(player.flags & flags.def)), 2, difficulty)
      }
    }
  }

  private setPanel(panel: Panel) {
    if (panel === this.panel) return
    this.panel = panel
    this.setScoreboard(false)
    this.onPanel(panel)
  }

  private setScoreboard(open: boolean) {
    if (open === this.scoreboard) return
    this.scoreboard = open
    this.onScoreboard(open)
  }

  private routeKey(event: KeyboardEvent) {
    if (!this.started || event.defaultPrevented || event.isComposing) return false
    const { keys } = this.settings
    const code = event.code
    if (this.panel === 'settings') return false
    if (this.panel === 'buy') {
      if (code === keys.menu || code === keys.buy) {
        if (!event.repeat) void this.lock().catch(() => this.setPanel('settings'))
      } else if (code === keys.autoBuy) {
        if (!event.repeat) this.autoBuy()
      } else if (/^Digit[1-4]$/.test(code)) {
        if (!event.repeat) this.buy(code === 'Digit1' ? 10 : Number(code.at(-1)))
      } else if (code === keys.ready) {
        if (!event.repeat) {
          this.purchase(2, 0)
          void this.lock().catch(() => this.setPanel('settings'))
        }
      } else {
        return false
      }
      event.preventDefault()
      return true
    }
    if (!this.input.locked) return false
    if (code === keys.menu) {
      event.preventDefault()
      document.exitPointerLock()
      return true
    }
    if (code === keys.scoreboard) {
      event.preventDefault()
      this.setScoreboard(true)
      return true
    }
    if (this.phase !== layout.phase.buy) return false
    if (code === keys.ready || code === keys.autoBuy || code === keys.buy) {
      event.preventDefault()
      if (event.repeat) return true
      if (code === keys.ready) this.purchase(2, 0)
      else if (code === keys.autoBuy) this.autoBuy()
      else {
        this.finishHint('buy')
        this.setPanel('buy')
        document.exitPointerLock()
      }
      return true
    }
    return false
  }

  private purchase(kind: number, arg: number) {
    if (this.phase !== layout.phase.buy) return false
    if (kind !== 2) {
      this.finishHint('buy')
      this.audio.ui()
    }
    return this.sim.game.command(localSlot, kind, arg)
  }

  private finishHint(id: HintId) {
    if (this.hint !== id) return
    this.settings.hintsDone = [...this.settings.hintsDone, id]
    try { saveSettings(this.settings) } catch { /* Storage can be disabled. */ }
    this.hint = undefined
  }

  private updateHint(view: GameView) {
    if (!this.input.locked) return
    const phase = view.header.phase
    const live = phase === layout.phase.live || phase === layout.phase.bombPlanted
    const eligible = (id: HintId) => {
      if (id === 'buy') return phase === layout.phase.buy && view.header.roundNo > 1
      if (id === 'objective') return view.view.interact === layout.interact.plant || view.view.interact === layout.interact.defuse
      return live
    }
    if (this.hint && !eligible(this.hint)) this.hint = undefined
    this.hint ??= hintIds.find((id) => !this.settings.hintsDone.includes(id) && eligible(id))
    const b = layout.buttons
    const input = view.local.prevButtons
    if (input & (b.forward | b.back | b.left | b.right)) this.finishHint('move')
    if (input & b.fire) this.finishHint('shoot')
    if (input & b.walk) this.finishHint('walk')
    if (input & b.use) this.finishHint('objective')
  }

  private updateEchoes(view: GameView, player: GameView['players'][number], now: number) {
    this.echoes = this.echoes.filter((echo) => now - echo.at < 900)
    const listenerTeam = (view.players.find((p) => p.slot === localSlot)?.flags ?? 0) & flags.def
    for (const event of this.events) {
      if (event.kind === kinds.phaseChange && event.arg === layout.phase.buy) {
        this.echoes.length = 0
        continue
      }
      if (event.slotA === player.slot) continue
      const position = event.source ?? event.position
      const radius = noiseRadius(event)
      if (!radius || Math.hypot(position[0] - player.position[0], position[1] - player.position[1],
        position[2] - player.position[2]) > radius) continue
      const source = view.players.find((p) => p.slot === event.slotA)
      if (source) this.echoes.push({ position, at: now, enemy: (source.flags & flags.def) !== listenerTeam })
    }
    if (this.echoes.length > 64) this.echoes.splice(0, this.echoes.length - 64)
    this.updateHint(view)
  }

  private rate() { return this.sim.game.fast_forward() ? 4 : 1 }

  private pulse(now: number) {
    if (!this.started) {
      this.time = now
      return
    }
    this.accumulated = Math.min(this.accumulated + now - this.time, tickMs * maxSteps)
    this.time = now
    const game = this.sim.game
    for (let step = 0; step < maxSteps * 4; step++) {
      const interval = tickMs / this.rate()
      if (this.accumulated < interval) break
      this.input.sample(++this.seq, this.tick, this.cmd)
      game.push_input(localSlot, this.packet)
      game.tick()
      this.tick = (this.tick + 1) >>> 0
      const events: GameEvent[] = decodeEvents(game.take_events())
      const hasSources = events.some((e) => e.kind === kinds.shot || e.kind === kinds.hitBody || e.kind === kinds.hitHead)
      const tickView = hasSources ? this.sim.readView(localSlot, 1) : undefined
      for (const event of events) {
        if (event.kind === kinds.phaseChange) {
          this.phase = event.arg
          if (window.__tcStrike) window.__tcStrike.phase = phaseNames[event.arg]
          if (event.arg === layout.phase.buy) {
            const local = this.sim.readView(localSlot, 1).players.find((p) => p.slot === localSlot)
            if (local) {
              const spawn = decodeAngles(local.yaw, local.pitch)
              this.input.setAim(spawn.yaw, spawn.pitch)
            }
          } else if (this.panel === 'buy') {
            this.setPanel('settings')
          }
        }
        if (event.kind === kinds.shot || event.kind === kinds.hitBody || event.kind === kinds.hitHead) {
          event.source = tickView?.players.find((p) => p.slot === event.slotA)?.position
        }
      }
      this.events.push(...events)
      // The worker continues running while rendering is suspended.
      if (this.events.length > 256) this.events.splice(0, this.events.length - 256)
      this.accumulated -= interval
    }
    if (window.__tcStrike) window.__tcStrike.tick = this.tick
  }

  dispose() {
    this.worker.terminate()
    this.listeners.abort()
    cancelAnimationFrame(this.animation)
    this.input.dispose()
    this.audio.dispose()
    this.sim.game.free()
    delete window.__tcStrike
  }
}
