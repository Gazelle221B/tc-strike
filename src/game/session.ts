import { Room } from '../net/room'
import type { RoomInfo } from '../net/room'
import type { Member } from '../net/protocol'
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
export type Aim = Input['aim'] & { swayX: number; swayY: number }

const soloSeed = 0x4d495354
const tickMs = 1000 / params.tickRate
const maxSteps = 4
const noPredictedShots = new Float32Array()
const phaseNames = Object.keys(layout.phase)
const { eventKind: kinds, playerFlags: flags } = layout
const difficultyIndex = (settings: Settings) => ['easy', 'normal', 'hard'].indexOf(settings.botDifficulty)
const botSlots = [1, 2, 3, 4, 5]

type Draw = (view: GameView, aim: Aim, events: GameEvent[], echoes: Echo[], hint: HintId | undefined, now: number, predictedShots: Float32Array) => void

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
  private readonly room: Room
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
  private localSlot = 0
  private ownRound = 1
  private waitingForSnapshot = false
  private client = false
  private seq = 0
  private started = false
  private phase: number = layout.phase.buy
  private panel: Panel = 'none'
  private hint?: HintId
  private scoreboard = false

  constructor(private readonly sim: LocalSim, private readonly canvas: HTMLCanvasElement, private readonly settings: Settings,
    backend: Backend, draw: Draw, onLock: (locked: boolean) => void, private readonly onPanel: (panel: Panel) => void,
    private readonly onScoreboard: (open: boolean) => void, onFatal: (error: unknown) => void,
    onRoom: (info: RoomInfo) => void) {
    this.configureSolo()
    this.packet.set([layout.types.input, layout.proto, 1, 0])
    window.__tcStrike = { tick: 0, backend, phase: 'buy' }
    this.audio = new Sfx(settings, (from, to) => sim.game.los(...from, ...to))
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
    this.room = new Room({
      hash: sim.game.content_hash(), name: () => this.settings.name,
      view: () => sim.readView(this.localSlot, 1),
      possess: (slot, team, bot) => {
        const game = sim.game
        if (!game.set_slot(slot, team, bot ? 2 : 1, difficultyIndex(settings))) return false
        if (!bot) game.set_online()
        return true
      },
      snapshot: (slot) => sim.game.snapshot(slot),
      checkpoint: () => sim.game.checkpoint(),
      input: (slot, bytes) => { sim.game.push_input(slot, bytes) },
      command: (slot, kind, arg) => { sim.game.command(slot, kind, arg) },
      applySnapshot: (bytes) => this.applySnapshot(bytes),
      events: (bytes) => this.receiveEvents(bytes),
      becomeClient: (slot, seed) => this.becomeClient(slot, seed),
      becomeHost: (slot, seed, epoch, members, checkpoint) => this.becomeHost(slot, seed, epoch, members, checkpoint),
      fallback: () => this.fallback(),
    }, soloSeed, onRoom, undefined, onFatal)
    const { signal } = this.listeners
    document.addEventListener('keyup', (event) => {
      if (event.code === settings.keys.scoreboard) {
        event.preventDefault()
        this.setScoreboard(false)
      }
    }, { signal })
    window.addEventListener('blur', () => this.setScoreboard(false), { signal })
    window.addEventListener('pagehide', () => this.room.dispose(), { signal, once: true })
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
        this.animation = requestAnimationFrame(frame)
        if (this.waitingForSnapshot) return
        const rate = this.rate()
        const view = sim.readView(this.localSlot, (this.accumulated * rate) / tickMs)
        const local = view.players.find((player) => player.slot === this.localSlot)
        const player = cameraPlayer(view)
        this.input.scoped = !!(local && local.flags & flags.scoped)
        if (local) this.input.setWeapon(local.weaponId)
        const aim = { ...this.input.aim, swayX: this.input.mouseSway.x, swayY: this.input.mouseSway.y }
        this.input.mouseSway.x = this.input.mouseSway.y = 0
        if (this.started && player) {
          const yaw = view.view.spectateSlot === layout.none ? aim.yaw : decodeAngles(player.yaw, player.pitch).yaw
          const ear: Vec3 = [player.position[0], player.position[1] + view.view.eyeHeight, player.position[2]]
          this.updateEchoes(view, player, now)
          this.audio.frame(view, this.events, ear, yaw)
        }
        draw(view, aim, this.events, this.echoes, this.hint, now,
          this.client ? sim.game.take_predicted_shots() : noPredictedShots)
        this.events.length = 0
      } catch (error) {
        onFatal(error)
      }
    }
    this.animation = requestAnimationFrame(frame)
    this.room.open()
  }

  join(code: string) { this.room.open(code) }

  private configureSolo() {
    const game = this.sim.game
    const difficulty = difficultyIndex(this.settings)
    if (!game.set_solo(true) || !game.set_slot(0, layout.team.atk, 1, difficulty) ||
        !botSlots.every((slot) => game.set_slot(slot, slot < 3 ? layout.team.atk : layout.team.def, 2, difficulty))) {
      throw new Error('Failed to create the 3v3 roster')
    }
  }

  private swapGame(slot: number, seed: number, client: boolean) {
    const game = this.sim.reset(seed, client ? 1 : 0)
    this.waitingForSnapshot = this.client = client
    this.localSlot = slot
    this.tick = this.seq = this.accumulated = 0
    this.events.length = this.echoes.length = 0
    this.time = performance.now()
    this.closeBuy()
    return game
  }

  private becomeClient(slot: number, seed: number) {
    this.swapGame(slot, seed, true)
  }

  private becomeHost(slot: number, seed: number, epoch: number, members: Member[], checkpoint?: Uint8Array) {
    const game = this.swapGame(slot, seed, false)
    if (checkpoint) game.resume(checkpoint)
    game.set_epoch(epoch & 0xff)
    game.set_online()
    for (const member of members) {
      if (!game.set_slot(member.slot, member.team, member.bot ? 2 : 1, difficultyIndex(this.settings)))
        throw new Error('Failed to restore the room roster')
    }
    this.syncView(this.sim.readView(slot, 1), true)
  }

  private fallback() {
    this.swapGame(0, soloSeed, false)
    this.configureSolo()
    this.syncView(this.sim.readView(0, 1), true)
  }

  private syncView(view: GameView, reset = false) {
    const h = view.header
    const openedBuy = h.phase === layout.phase.buy && (this.phase !== h.phase || this.ownRound !== h.roundNo)
    this.phase = h.phase
    this.ownRound = h.roundNo
    this.tick = h.tick
    if (reset || openedBuy) {
      const local = view.players.find((p) => p.slot === this.localSlot)
      if (local) {
        const aim = decodeAngles(local.yaw, local.pitch)
        this.input.setAim(aim.yaw, aim.pitch, !reset)
      }
    }
    if (this.phase !== layout.phase.buy) this.closeBuy()
    this.updateDebug()
  }

  private applySnapshot(bytes: Uint8Array) {
    if (!this.sim.game.apply_snapshot(bytes)) return false
    const view = this.sim.readView(this.localSlot, 1)
    this.syncView(view, this.waitingForSnapshot)
    this.waitingForSnapshot = false
    return true
  }

  private receiveEvents(bytes: Uint8Array) {
    const essential = (kind: number) => kind === kinds.kill || kind === kinds.roundEnd ||
      kind === kinds.phaseChange || kind === kinds.purchase || kind === kinds.buyDenied ||
      (kind >= kinds.plantStart && kind <= kinds.bombPicked)
    const events = decodeEvents(bytes).filter((e) => {
      const age = (this.tick - e.tickLo) & 0xffff
      return age <= 16 || age >= 0x8000 || essential(e.kind)
    })
    this.present(events)
  }

  lock() {
    void this.audio.resume()
    return lockPointer(this.canvas)
  }

  buy(item: number) { return this.purchase(1, item) }
  autoBuy() { return this.purchase(3, 0) }

  openBuy() {
    if (this.phase !== layout.phase.buy || this.panel === 'settings') return
    this.finishHint('buy')
    this.setPanel('buy')
  }

  closeBuy() {
    if (this.panel === 'buy') this.setPanel('none')
  }

  updateSettings() {
    if (this.client) return
    const difficulty = difficultyIndex(this.settings)
    if (this.panel === 'settings') this.setScoreboard(false)
    const view = this.sim.readView(this.localSlot, 1)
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
    if (event.defaultPrevented || event.isComposing) return false
    const { keys } = this.settings
    const code = event.code
    if (this.panel === 'settings') return false
    if (this.panel === 'buy') {
      if (code === keys.buy) {
        if (!event.repeat) this.closeBuy()
      } else if (code === keys.autoBuy) {
        if (!event.repeat) this.autoBuy()
      } else if (/^Digit[1-4]$/.test(code)) {
        if (!event.repeat) this.buy(code === 'Digit1' ? 10 : Number(code.at(-1)))
      } else if (code === keys.ready) {
        if (!event.repeat) {
          this.purchase(2, 0)
          this.closeBuy()
        }
      } else {
        return false
      }
      event.preventDefault()
      return true
    }
    if (!this.started || !this.input.locked) return false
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
      else this.openBuy()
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
    if (this.client) return this.room.sendCommand(kind, arg)
    const { game } = this.sim
    const accepted = game.command(this.localSlot, kind, arg)
    if (!this.started && !this.room.active && kind !== 2) {
      game.flush_buy_commands()
      this.present(decodeEvents(game.take_events()))
    }
    return accepted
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
    const listenerTeam = (view.players.find((p) => p.slot === this.localSlot)?.flags ?? 0) & flags.def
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

  private present(events: GameEvent[]) {
    const hasSources = events.some((e) => e.kind === kinds.shot || e.kind === kinds.hitBody || e.kind === kinds.hitHead)
    const view = hasSources && !this.waitingForSnapshot ? this.sim.readView(this.localSlot, 1) : undefined
    for (const event of events) {
      if (event.kind === kinds.shot || event.kind === kinds.hitBody || event.kind === kinds.hitHead) {
        event.source = view?.players.find((p) => p.slot === event.slotA)?.position
      }
    }
    this.events.push(...events)
    if (this.events.length > 256) this.events.splice(0, this.events.length - 256)
  }

  private updateDebug() {
    if (window.__tcStrike) {
      window.__tcStrike.phase = phaseNames[this.phase]
      window.__tcStrike.tick = this.tick
    }
  }

  private pulse(now: number) {
    this.room.update(now)
    if ((!this.started && !this.room.active) || this.room.isMigrating || (this.client && !this.room.isClient)) {
      this.time = now
      this.accumulated = 0
      return
    }
    this.accumulated = Math.min(this.accumulated + Math.max(0, now - this.time), tickMs * maxSteps)
    this.time = now
    const game = this.sim.game
    for (let step = 0; step < maxSteps * this.rate(); step++) {
      const interval = tickMs / this.rate()
      if (this.accumulated < interval) break
      this.seq = (this.seq + 1) >>> 0
      this.input.sample(this.seq, game.view_tick(), this.cmd)
      if (this.client) {
        this.room.sendInput(game.local_input(this.cmd), this.seq, now)
        game.tick()
      } else {
        game.push_input(this.localSlot, this.packet)
        game.tick()
        this.tick = game.view_tick()
        const bytes = game.take_events()
        const events = decodeEvents(bytes)
        const phase = events.some((event) => event.kind === kinds.phaseChange)
        if (phase) this.syncView(this.sim.readView(this.localSlot, 1))
        this.present(events)
        this.room.hostStep(this.tick, bytes,
          events.some((event) => event.kind === kinds.phaseChange && event.arg === layout.phase.buy), now)
      }
      this.accumulated -= interval
    }
    this.updateDebug()
  }

  dispose() {
    this.room.dispose()
    this.worker.terminate()
    this.listeners.abort()
    cancelAnimationFrame(this.animation)
    this.input.dispose()
    this.audio.dispose()
    this.sim.game.free()
    delete window.__tcStrike
  }
}
