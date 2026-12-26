import { decodeAngles } from '../game/input'
import { Eliminations } from '../game/highlights'
import { decodeEvents, layout, locateShots } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { noiseRadius } from '../game/session'
import type { ReelRecorder } from '../game/reel'
import type { Echo } from '../game/session'
import { LocalSim, params } from '../game/sim'
import type { GameRenderer, ShotCamera } from '../render/renderer'

const { phase, eventKind: k, playerFlags: flags } = layout
export { botMatch } from './bots'
// Match point. The last defender must recover a planted site.
export const showSeed = 2155
export const benchSeed = 360
export const playerNames = ['Rook', 'Nori', 'Keel', 'Volt', 'Kite', 'Delta']
export const emptyShots = new Float32Array()
export const tickMs = 1000 / params.tickRate

export function advance(sim: LocalSim, steps: number, events?: GameEvent[]) {
  const game = sim.game
  for (let i = 0; i < steps; i++) {
    game.tick()
    const bytes = game.take_events()
    if (events && bytes.length) events.push(...decodeEvents(bytes))
  }
}

/** A separate deterministic game forecasts camera cuts. Neither live nor network play imports its state. */
export class Director {
  private future: { at: number; slot: number; kill: boolean }[] = []
  private lookahead = 0
  private subject = 0
  private holdUntil = 0
  private previousRound = -1
  private overheadUntil = 0
  private done = false
  constructor(private readonly forecast: LocalSim) {}

  private predict(until: number, stopAtPlay = Infinity) {
    const game = this.forecast.game
    while (this.lookahead < until && !this.done) {
      this.lookahead++
      game.tick()
      const bytes = game.take_events()
      if (!bytes.length) continue
      let found = false
      for (const e of decodeEvents(bytes)) {
        if (e.kind === k.phaseChange && e.arg === phase.matchEnd) this.done = true
        if (e.kind === k.kill || e.kind === k.planted || e.kind === k.defused || e.kind === k.exploded) {
          const slot = e.kind === k.exploded ? layout.none : e.slotA
          this.future.push({ at: this.lookahead, slot, kill: e.kind === k.kill })
          if (this.lookahead >= stopAtPlay) found = true
        }
      }
      if (found) break
    }
  }

  nextPlay(tick: number) {
    const after = tick + Math.round(params.tickRate * 2.65)
    let cut = this.future.find(c => c.at > after)
    if (!cut) {
      this.predict(tick + params.tickRate * 170, after + 1)
      cut = this.future.find(c => c.at > after)
    }
    this.holdUntil = this.overheadUntil = 0
    return cut ? Math.max(tick, cut.at - 2 * params.tickRate) : Math.max(tick, this.lookahead - Math.round(params.tickRate * .5))
  }

  follow(view: GameView, choice: number) {
    const { tick, phase: mode, bombSlot, roundNo } = view.header
    const alive = (slot: number) => view.players.find(p => p.slot === slot && p.hp > 0)
    this.predict(tick + Math.round(params.tickRate * 2.65))
    while (this.future.length && this.future[0].at < tick - params.tickRate * 1.15) this.future.shift()
    const next = this.future.find(c => c.slot !== layout.none && alive(c.slot))
    if (this.previousRound !== roundNo) {
      this.holdUntil = 0
      this.overheadUntil = tick + Math.round(params.tickRate * 1.9)
      this.previousRound = roundNo
    }
    if (next && (tick >= this.holdUntil || !alive(this.subject))) {
      this.subject = next.slot
      this.holdUntil = next.at + Math.round(params.tickRate * (next.kill ? 1.15 : .8))
      this.overheadUntil = 0
    } else if (!alive(this.subject) || (!next && tick > this.holdUntil && alive(bombSlot))) {
      this.subject = alive(bombSlot)?.slot ?? view.players.find(p => p.hp > 0)?.slot ?? 0
    }
    const slot = choice >= 0 && alive(choice) ? choice : this.subject
    const aerial = choice === -2 || (choice === -1 && (tick < this.overheadUntil || mode === phase.buy))
    return { slot, aerial }
  }

  dispose() { this.forecast.game.free() }
}

export function orbit(view: GameView, slot: number, now: number, reduced: boolean): ShotCamera {
  const focus = view.players.find(p => p.slot === slot)
  const [x, y, z] = focus?.position ?? view.header.bombPosition
  const sweep = reduced ? 0 : Math.sin(now / 5100) * 0.36
  const away = z > -2 ? 1 : -1
  const eye: Vec3 = [Math.min(24, Math.max(-24, x + 5.2 * sweep + (x > 0 ? -2.3 : 2.3))),
    6.5, Math.min(23, Math.max(-23, z + away * 6.8))]
  return { eye, target: [x, y + .8, z - away * 1.3], fov: 62 }
}

export function actorAim(view: GameView) {
  const slot = view.view.spectateSlot === layout.none ? view.header.localSlot : view.view.spectateSlot
  const player = view.players.find(p => p.slot === slot)
  return { ...decodeAngles(player?.yaw ?? 0, player?.pitch ?? 0), swayX: 0, swayY: 0 }
}

export class Observer {
  readonly kills = new Eliminations()
  private echoes: Echo[] = []
  private slot = -1
  private phase = -1
  constructor(readonly sim: LocalSim, readonly graphics: GameRenderer) {}
  readonly los = (from: Vec3, to: Vec3) => this.sim.game.los(...from, ...to)

  resetCamera() {
    this.echoes = []
    this.slot = -1
  }

  // Preserve scoring and the replay tail across a skip. Never play a backlog of one-shot sounds.
  seek(target: number, recorder: ReelRecorder) {
    const sim = this.sim
    const pending: GameEvent[] = []
    for (let tick = sim.game.view_tick() + 1; tick <= target; tick++) {
      advance(sim, 1, pending)
      if (tick % 5 && tick !== target && !pending.some(e => e.kind === k.phaseChange)) continue
      const view = sim.readView(0, 1)
      locateShots(view, pending)
      this.kills.update(view, pending)
      recorder.push(view, pending)
      pending.length = 0
    }
  }

  draw(view: GameView, events: GameEvent[], ms: number, camera?: ShotCamera) {
    const slot = view.header.localSlot
    const own = view.players.find(p => p.slot === slot)!
    if (this.slot !== slot || (this.phase !== phase.buy && view.header.phase === phase.buy)) {
      this.slot = slot
      this.echoes = []
      this.graphics.resetShots()
    }
    this.phase = view.header.phase
    this.echoes = this.echoes.filter(e => ms - e.at < 900)
    for (const e of events) {
      const actor = view.players.find(p => p.slot === e.slotA)
      if (!actor) continue
      if (slot === actor.slot || !noiseRadius(e)) continue
      const source = e.source ?? e.position
      const dist = Math.hypot(source[0] - own.position[0], source[2] - own.position[2])
      if (dist < noiseRadius(e)) this.echoes.push({ position: source, at: ms, enemy: !!(actor.flags & flags.def) })
    }
    const chain = this.kills.update(view, events)
    const aim = actorAim(view)
    this.graphics.draw(view, aim, events, camera ? [] : this.echoes, ms, this.los, emptyShots, { camera, broadcast: true })
    return { chain, aim, own }
  }
}
