import { Sfx } from '../audio/sfx'
import { Input, lockPointer } from '../game/input'
import { decodeEvents, layout } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { enemyHex, keyLabel } from '../game/settings'
import type { Settings } from '../game/settings'
import { LocalSim, params } from '../game/sim'
import { effectiveFov } from '../render/renderer'
import type { GameRenderer } from '../render/renderer'
import { Drill, HOLD_SECONDS, multiplier, RUN_SECONDS, stageAt, stages } from './rangeDrill'
import type { Drone, Summary, Tally } from './rangeDrill'
import { loadRecords, saveRecords } from './rangeRecords'
import type { Best, Records } from './rangeRecords'
import { rangeGame } from './rangeSim'
import { Venue } from './rangeVenue'

/** ready → hold → live → over → results. Losing the mouse during hold or live leads to paused. */
export type Mode = 'ready' | 'hold' | 'live' | 'paused' | 'over' | 'results'
export interface Pop { id: number; at: number; kind: 'core' | 'shell' | 'escaped'; points: number; reaction: number; streak: number }
export interface Outcome { summary: Summary; weapon: number; previous?: Best; record: boolean }
export interface Frame {
  mode: Mode
  now: number
  /** Seconds left on the run clock. */
  left: number
  /** Seconds until the lane goes live. */
  hold: number
  resumed: boolean
  stage: number
  stageAge: number
  tally: Tally
  multiplier: number
  pops: Pop[]
  marker?: Pop
  view: GameView
  fov: number
  scoped: boolean
  weapon: number
  /** Screen anchors for the callouts on the display drone. */
  anchors?: { core?: Anchor; ring?: Anchor }
}
interface Anchor { left: string; top: string }

const tickMs = 1000 / params.tickRate
const step = 1 / params.tickRate
const { eventKind: kinds, buttons, playerFlags: flags } = layout
const noShots = new Float32Array()
const OVER_SECONDS = 1.1
const RESUME_SECONDS = 1.5
const audible = new Set<number>([kinds.shot, kinds.footstep, kinds.reloadStart, kinds.dryFire])
/** Keep the weapon on test, both feet on the firing line and the objective out of it. */
const allowed = buttons.forward | buttons.back | buttons.left | buttons.right | buttons.crouch | buttons.walk |
  buttons.fire | buttons.scope | buttons.reload
const display: Vec3 = [23.05, 1.86, 11.75]

export const restartKey = (settings: Settings) => keyLabel(settings.keys.autoBuy)

export class RangeEngine {
  static async create(graphics: GameRenderer, settings: Settings, hooks: Hooks) {
    return new RangeEngine(await LocalSim.create(1), graphics, settings, hooks)
  }

  readonly records: Records = loadRecords()
  private mode: Mode = 'ready'
  private readonly input: Input
  private readonly audio: Sfx
  private readonly venue: Venue
  private readonly worker: Worker
  private readonly packet = new Uint8Array(4 + layout.input.size)
  private readonly command = this.packet.subarray(4)
  private readonly los = (from: Vec3, to: Vec3) => this.sim.game.los(...from, ...to)
  private drill: Drill
  private events: GameEvent[] = []
  private cues: GameEvent[] = []
  private pops: Pop[] = []
  private marker?: Pop
  private popId = 0
  private seq = 0
  private accumulated = 0
  private time = performance.now()
  private clock = 0
  private hold = 0
  private resumed = false
  private overAt = 0
  private animation = 0
  private capturing = false
  private fresh = true
  private stopped = false

  private constructor(private readonly sim: LocalSim, private readonly graphics: GameRenderer,
    private readonly settings: Settings, private readonly hooks: Hooks) {
    this.packet.set([layout.types.input, layout.proto, 1, 0])
    try {
      this.drill = this.load()
      this.venue = new Venue(graphics.scene, matchMedia('(prefers-reduced-motion: reduce)').matches)
    } catch (error) {
      sim.game.free()
      throw error
    }
    this.audio = new Sfx(settings, this.los, false)
    this.input = new Input(graphics.canvas, settings, (locked) => this.guard(() => this.onLock(locked)), (event) => this.onKey(event))
    this.worker = new Worker(new URL('../game/pulse.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = () => this.guard(() => this.pulse(performance.now()))
    this.worker.onerror = (event) => this.fail(event.message)
    const frame = (now: number) => {
      if (this.stopped) return
      this.animation = requestAnimationFrame(frame)
      this.guard(() => this.draw(now))
    }
    this.animation = requestAnimationFrame(frame)
    this.setMode('ready')
  }

  get weapon() { return this.records.weapon }

  select(weapon: number) {
    if (this.mode !== 'ready' && this.mode !== 'results' || weapon === this.records.weapon) return
    this.records.weapon = weapon
    saveRecords(this.records)
    this.drill = this.load()
    this.audio.ui()
    this.hooks.changed()
  }

  /** Takes the mouse, then starts a run or continues the paused one. */
  async start(fresh: boolean) {
    if (this.capturing || this.mode === 'over') return
    if (fresh && this.input.locked) return this.begin()
    this.fresh = fresh
    this.capturing = true
    this.hooks.capture(true, '')
    void this.audio.resume()
    // Browsers refuse a new lock for about a second after Esc, so keep asking for a moment.
    const deadline = performance.now() + 2600
    while (!this.stopped && !this.input.locked && performance.now() < deadline) {
      try { await lockPointer(this.graphics.canvas) } catch { /* Asked again below. */ }
      await new Promise((done) => setTimeout(done, this.input.locked ? 0 : 140))
    }
    this.capturing = false
    if (this.stopped) {
      if (document.pointerLockElement === this.graphics.canvas) document.exitPointerLock()
      return
    }
    this.hooks.capture(false, this.input.locked ? '' : 'The browser did not hand over the mouse. Click again.')
  }

  dispose() {
    if (this.stopped) return
    this.stopped = true
    cancelAnimationFrame(this.animation)
    this.worker.terminate()
    this.input.dispose()
    this.audio.dispose()
    this.venue.dispose()
    this.sim.game.free()
    this.graphics.resetScene()
  }

  private guard(run: () => void) {
    if (this.stopped) return
    try { run() } catch (error) { this.fail(error) }
  }

  private fail(error: unknown) {
    if (this.stopped) return
    console.error('Live Range stopped.', error)
    this.dispose()
    this.hooks.failed(error instanceof Error ? error.message : String(error))
  }

  private setMode(mode: Mode) {
    this.mode = mode
    this.worker.postMessage(mode === 'hold' || mode === 'live' || mode === 'over')
    this.hooks.mode(mode)
  }

  /** A fresh simulation per run: full magazine, settled aim, new launch order. */
  private load() {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]
    const game = rangeGame(seed, this.records.weapon)
    // LocalSim starts with the match rules. Its reader works with any world in the same memory.
    this.sim.game.free()
    this.sim.game = game
    this.graphics.resetScene()
    this.events = []
    this.cues = []
    this.pops = []
    this.marker = undefined
    this.clock = this.accumulated = this.seq = 0
    this.time = performance.now()
    return new Drill(seed, this.records.weapon, params.combat.headRadius, this.los)
  }

  private begin() {
    this.drill = this.load()
    this.venue.clear()
    this.input.setAim(0, -0.01)
    this.resumed = false
    this.hold = HOLD_SECONDS
    this.cue(kinds.bombBeep)
    this.setMode('hold')
  }

  private onLock(locked: boolean) {
    if (locked) {
      if (this.mode === 'ready' || this.mode === 'results' || this.mode === 'paused' && this.fresh) this.begin()
      else if (this.mode === 'paused') {
        this.resumed = this.clock > 0
        this.hold = this.resumed ? RESUME_SECONDS : HOLD_SECONDS
        this.time = performance.now()
        this.accumulated = 0
        this.cue(kinds.bombBeep)
        this.setMode('hold')
      }
    } else if (this.mode === 'hold' || this.mode === 'live') {
      this.drill.interrupt(this.clock)
      this.setMode('paused')
    }
  }

  private onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.code !== this.settings.keys.autoBuy) return false
    event.preventDefault()
    if (!event.repeat && this.hooks.mayStart()) void this.start(true)
    return true
  }

  /** Interface sounds reuse the match cues, heard at the player's ear. */
  private cue(kind: number) {
    this.cues.push({ kind, slotA: 0, slotB: layout.none, arg: kind === kinds.phaseChange ? layout.phase.live : 0,
      position: [...this.sim.readView(0, 1).local.position], tickLo: 0 })
  }

  private pulse(now: number) {
    if (this.mode !== 'hold' && this.mode !== 'live' && this.mode !== 'over') {
      this.time = now
      return
    }
    if (document.hidden && this.input.locked) document.exitPointerLock()
    this.accumulated = Math.min(this.accumulated + Math.max(0, now - this.time), 250)
    this.time = now
    while (this.accumulated >= tickMs && (this.mode === 'hold' || this.mode === 'live' || this.mode === 'over')) {
      this.accumulated -= tickMs
      this.tick(now)
    }
  }

  private tick(now: number) {
    const { game } = this.sim
    const live = this.mode === 'live'
    this.input.sample(++this.seq, game.view_tick(), this.command)
    const data = new DataView(this.command.buffer, this.command.byteOffset, this.command.byteLength)
    const held = data.getUint16(layout.input.buttons, true)
    data.setUint16(layout.input.buttons, held & (live ? allowed : allowed & ~buttons.fire & ~buttons.reload), true)
    this.command[layout.input.weaponSel] = layout.weaponSelection.none
    game.push_input(0, this.packet)
    game.tick()
    const view = this.sim.readView(0, 1)
    const { position } = view.local
    const eye: Vec3 = [position[0], position[1] + view.view.eyeHeight, position[2]]
    if (live) {
      this.clock += step
      for (const _ of this.drill.step(this.clock, eye)) this.pop('escaped', 0, 0, now)
    }
    for (const event of decodeEvents(game.take_events()) as GameEvent[]) {
      if (event.slotA !== 0 || !audible.has(event.kind)) continue
      event.source = position
      this.events.push(event)
      if (event.kind === kinds.shot && event.arg !== 0) this.resolve(event, eye, now)
    }
    if (this.mode === 'hold') {
      const before = Math.ceil(this.hold)
      this.hold -= step
      if (this.hold <= 0) {
        this.cue(kinds.phaseChange)
        this.setMode('live')
      } else if (Math.ceil(this.hold) < before && !this.resumed) this.cue(kinds.bombBeep)
    } else if (live && this.clock >= RUN_SECONDS) {
      this.overAt = now
      this.drill.drones.length = 0
      this.cue(kinds.planted)
      this.setMode('over')
    } else if (this.mode === 'over' && now - this.overAt >= OVER_SECONDS * 1000) this.finish()
  }

  /** The simulation decided where the bullet went. A drone in its path takes it instead of the wall. */
  private resolve(event: GameEvent, eye: Vec3, now: number) {
    const hit = this.drill.fire(eye, event.position, this.clock)
    if (!hit) return
    event.position = hit.point
    this.events.push({ ...event, kind: hit.core ? kinds.hitHead : kinds.hitBody, arg: 0 }, { ...event, kind: kinds.kill })
    this.venue.shatter(hit.drone.position, hit.point, eye, hit.core, now)
    this.pop(hit.core ? 'core' : 'shell', hit.points, hit.reaction, now, hit.streak)
  }

  private pop(kind: Pop['kind'], points: number, reaction: number, now: number, streak = 0) {
    const pop = { id: ++this.popId, at: now, kind, points, reaction, streak }
    this.pops = [pop, ...this.pops].slice(0, 3)
    if (kind !== 'escaped') this.marker = pop
  }

  private finish() {
    const summary = this.drill.summary()
    const { weapon, best } = this.records
    const previous = best[weapon]
    const record = summary.score > (previous?.score ?? 0)
    if (record) {
      best[weapon] = { score: summary.score, accuracy: summary.accuracy ?? 0, reaction: summary.reaction ?? 0 }
      saveRecords(this.records)
    }
    this.hooks.outcome({ summary, weapon, previous, record })
    this.setMode('results')
    if (this.input.locked) document.exitPointerLock()
  }

  private draw(now: number) {
    const { mode, input, settings, graphics } = this
    const playing = mode === 'hold' || mode === 'live' || mode === 'over' || mode === 'paused'
    const alpha = Math.min(1, this.accumulated / tickMs)
    const view = this.sim.readView(0, alpha)
    // The idle opponent only exists for the round rules.
    view.players = view.players.filter((player) => player.slot === 0)
    const player = view.players[0]
    const { position } = player
    const eye: Vec3 = [position[0], position[1] + view.view.eyeHeight, position[2]]
    input.scoped = Boolean(player.flags & flags.scoped)
    input.setWeapon(player.weaponId)
    // Between runs the camera frames the display drone beside the panel.
    const aim = playing ? { ...input.aim, inspecting: input.inspecting, swayX: input.mouseSway.x, swayY: input.mouseSway.y }
      : { yaw: 0.02, pitch: 0.03, swayX: 0, swayY: 0 }
    input.mouseSway.x = input.mouseSway.y = 0
    const drones = playing ? this.drill.drones : mode === 'ready' ? [this.exhibit(now)] : []
    const left = Math.max(0, RUN_SECONDS - this.clock)
    const stage = stageAt(this.clock)
    this.venue.frame(drones, playing ? this.clock : now / 1000, alpha, eye, enemyHex(settings), now)
    this.venue.write(mode === 'ready' || mode === 'results'
      ? { title: 'Live Range', value: String(this.records.best[this.weapon]?.score ?? 0), note: 'Best' }
      : { title: stages[stage].name, value: String(this.drill.tally.score), note: Math.ceil(left) + ' s', hot: mode === 'live' && left <= 5 })
    this.audio.frame(view, [...this.events, ...this.cues], eye, aim.yaw, Math.max(1, this.drill.tally.streak))
    this.cues.length = 0
    const events = this.events
    this.events = []
    graphics.draw(view, aim, events, [], now, this.los, noShots)
    this.pops = this.pops.filter((pop) => now - pop.at < 1100)
    this.hooks.frame({
      mode, now, left, hold: this.hold, resumed: this.resumed, stage, stageAge: this.clock - stages[stage].from,
      tally: { ...this.drill.tally }, multiplier: multiplier(this.drill.tally.streak), pops: this.pops,
      marker: this.marker && now - this.marker.at < 260 ? this.marker : undefined,
      view, fov: effectiveFov(view, settings), scoped: input.scoped, weapon: this.weapon,
      anchors: mode === 'ready' ? { core: graphics.project(display), ring: graphics.project([display[0] + 0.2, display[1] + 0.17, display[2]]) } : undefined,
    })
  }

  /** The drone on show: hovers in place and lets its timer run down again and again. */
  private exhibit(now: number): Drone {
    const time = now / 1000
    return { id: 0, slot: 0, spot: { id: 'display', hidden: display, shown: display, roam: display }, phase: 'up', position: display,
      before: display, exit: display, born: 0, seen: time - time % 4, window: 4.4, period: 0 }
  }
}

export interface Hooks {
  frame: (frame: Frame) => void
  mode: (mode: Mode) => void
  outcome: (outcome: Outcome) => void
  capture: (pending: boolean, error: string) => void
  changed: () => void
  failed: (message: string) => void
  /** False while the results are still settling, so stray presses cannot skip them. */
  mayStart: () => boolean
}
