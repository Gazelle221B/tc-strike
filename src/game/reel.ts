/**
 * Local recording of the last seconds of a round, for viewing after the match.
 *
 * A reel holds every player, including enemies the viewer never saw, so do not show it while the
 * match can still be influenced. Nothing in this module touches the network or the simulation.
 */
import { layout, validSnapshotFlags } from './layout'
import type { GameEvent, GameView, Vec3 } from './layout'
import { operation, tickAge } from './operations'
import { params } from './sim'

/** Ticks between samples: 64 Hz / 5 = 12.8 Hz. */
const sampleTicks = 5
// Broadcasts retain the full clutch through its defuse. Ordinary matches record 20 seconds.
const maxSeconds = 25
const windowTicks = maxSeconds * params.tickRate
const msPerTick = 1000 / params.tickRate
/** Longer gaps come from a hidden tab. The world holds still there instead of sliding. */
const maxBlendMs = 500

export const reelLimits = {
  durationMs: maxSeconds * 1000,
  sampleMs: sampleTicks * msPerTick,
  /** One frame per sample cell touched by the window, plus the newest view. */
  frames: windowTicks / sampleTicks + 2,
  events: 4096,
} as const

type Frozen<T> = T extends object ? { readonly [K in keyof T]: Frozen<T[K]> } : T
type Player = GameView['players'][number]

export interface Reel {
  readonly durationMs: number
  /** Ascending, starting at 0 and ending at `durationMs`. */
  readonly frames: readonly { readonly atMs: number; readonly view: Frozen<GameView> }[]
  /** In presentation order. */
  readonly events: readonly { readonly atMs: number; readonly event: Frozen<GameEvent> }[]
}

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

/**
 * Feed `push` once per drawn frame. Time comes from simulation ticks, so spectating at 4x speed
 * still plays back at normal speed.
 *
 * Recording stops at the first match-end view, which keeps the deciding round intact while the
 * result is shown. Call `finish` before the next buy phase, which discards the recording.
 */
export class ReelRecorder {
  private frames: { tick: number; view: GameView }[] = []
  private events: { tick: number; event: GameEvent }[] = []
  /** State immediately before the first sample, at most five entries per slot. */
  private carry = new Map<number, GameEvent>()
  private latest?: GameView
  private sealed = false

  constructor(private readonly seconds: 20 | 25 = 20) {}

  push(view: GameView, events: readonly GameEvent[]): void {
    const { phase } = layout
    const h = view.header
    if (h.phase === phase.buy) {
      this.clear()
      return
    }
    if (this.sealed && h.phase === phase.matchEnd) return
    const last = this.latest?.header
    if (this.sealed || (last && (h.roundNo !== last.roundNo || h.epoch !== last.epoch ||
        h.localSlot !== last.localSlot || h.tick < last.tick || h.phase < last.phase))) this.clear()
    this.sealed = h.phase === phase.matchEnd
    // Joined after the last round: there is nothing worth keeping.
    if (this.sealed && !this.frames.length) return

    this.dropBefore(h.tick - this.seconds * params.tickRate)
    this.latest = structuredClone(view)
    for (const event of events) this.events.push({ tick: h.tick, event: structuredClone(event) })
    const cell = (tick: number) => Math.floor(tick / sampleTicks)
    const sampled = this.frames.at(-1)
    if (!sampled || cell(h.tick) > cell(sampled.tick)) this.frames.push({ tick: h.tick, view: this.latest })
    // Shorten the window rather than leave a hole in it.
    while (this.events.length + this.carry.size > reelLimits.events && this.frames.length > 1) {
      this.dropBefore(this.frames[1].tick)
    }
    if (this.events.length + this.carry.size > reelLimits.events) {
      // Even a single sample cell can overflow. Advance the origin before folding its operations.
      this.frames[0] = { tick: h.tick, view: this.latest }
      this.discardBefore(h.tick, true)
    }
  }

  /** Snapshot of the recording so far. Recording is unaffected. */
  finish(): Reel | undefined {
    const first = this.frames[0]
    if (!first || !this.latest) return undefined
    const frames = [...this.frames]
    if (this.latest.header.tick > frames[frames.length - 1].tick) {
      frames.push({ tick: this.latest.header.tick, view: this.latest })
    }
    const at = (tick: number) => (tick - first.tick) * msPerTick
    return freeze({
      durationMs: at(this.latest.header.tick),
      frames: frames.map(({ tick, view }) => ({ atMs: at(tick), view })),
      events: [
        ...Array.from(this.carry.values(), event => ({ atMs: 0, event })),
        ...this.events.map(({ tick, event }) => ({ atMs: at(tick), event })),
      ],
    })
  }

  clear(): void {
    this.frames = []
    this.events = []
    this.carry.clear()
    this.latest = undefined
    this.sealed = false
  }

  private dropBefore(tick: number) {
    const from = this.frames.findIndex((frame) => frame.tick >= tick)
    if (from === 0) return
    this.frames.splice(0, from < 0 ? this.frames.length : from)
    // Include events between the cutoff and the first surviving sample, even across a tab gap.
    this.discardBefore(this.frames[0]?.tick ?? Infinity)
  }

  private discardBefore(start: number, enforceLimit = false) {
    let dropped = 0
    for (const { tick, event } of this.events) {
      if (tick >= start && (!enforceLimit || this.events.length - dropped + this.carry.size <= reelLimits.events)) break
      dropped++
      if (!operation(event.kind) || event.slotA >= layout.maxSlots) continue
      // Match Operations.read: one charge per owner, one latest reveal per target.
      const slot = event.kind === kinds.reveal ? event.slotB : event.slotA
      if (slot >= layout.maxSlots) continue
      const key = event.kind * layout.maxSlots + slot
      const old = this.carry.get(key)
      if (!old || tickAge(tick, old.tickLo) >= tickAge(tick, event.tickLo)) this.carry.set(key, event)
    }
    this.events.splice(0, dropped)
  }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const mixVec = (a: readonly number[], b: readonly number[], t: number): Vec3 =>
  [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]

function mixYaw(a: number, b: number, t: number) {
  const delta = ((b - a + 0x18000) & 0xffff) - 0x8000
  return Math.round(a + delta * t) & 0xffff
}

/**
 * The world at `ms` (clamped to the reel) and the events in `(previousMs, ms]`.
 *
 * Pass the previous playback time as `previousMs` on every frame, starting from -1, so each event is
 * returned exactly once. After a seek, pass `ms` itself to skip the events in between. Without it the
 * events of the last sample interval are returned, which repeats them at display frame rates.
 *
 * The result is a fresh copy; changing it cannot affect the reel.
 */
export function sampleReel(reel: Reel, ms: number, previousMs?: number): { view: GameView; events: GameEvent[] } {
  const now = Math.min(reel.durationMs, Math.max(0, ms || 0))
  const since = previousMs ?? now - reelLimits.sampleMs
  const events = reel.events.filter(({ atMs }) => atMs > since && atMs <= now)
    .map(({ event }) => structuredClone(event) as GameEvent)

  let low = 0
  let high = reel.frames.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (reel.frames[middle].atMs <= now) low = middle
    else high = middle - 1
  }
  const from = reel.frames[low]
  const to = reel.frames[low + 1]
  const view = structuredClone(from.view) as GameView
  if (!to || to.atMs - from.atMs > maxBlendMs) return { view, events }

  const t = (now - from.atMs) / (to.atMs - from.atMs)
  const a = from.view
  const b = to.view
  // Only the same body, alive on both sides, may move between samples.
  const { alive, def, bot } = layout.playerFlags
  const pairs = new Map<number, Frozen<Player>>()
  for (const player of a.players) {
    const next = b.players.find((p) => p.slot === player.slot)
    if (next && player.flags & next.flags & alive && !((player.flags ^ next.flags) & (def | bot))) {
      pairs.set(player.slot, next)
    }
  }
  for (const player of view.players) {
    const next = pairs.get(player.slot)
    if (!next) continue
    player.position = mixVec(player.position, next.position, t)
    player.yaw = mixYaw(player.yaw, next.yaw, t)
    player.pitch = Math.round(mix(player.pitch, next.pitch, t))
  }

  const { header } = view
  header.tick = Math.round(mix(header.tick, b.header.tick, t))
  if (header.phase === b.header.phase) {
    header.phaseTicksLeft = Math.round(mix(header.phaseTicksLeft, b.header.phaseTicksLeft, t))
  }
  if (header.bombState === b.header.bombState && header.bombSlot === b.header.bombSlot &&
      (header.bombSlot === layout.none || pairs.has(header.bombSlot))) {
    header.bombPosition = mixVec(header.bombPosition, b.header.bombPosition, t)
  }
  if (pairs.has(header.localSlot)) {
    view.local.position = mixVec(view.local.position, b.local.position, t)
    view.local.velocity = mixVec(view.local.velocity, b.local.velocity, t)
  }
  const camera = view.view.spectateSlot === layout.none ? header.localSlot : view.view.spectateSlot
  if (view.view.spectateSlot === b.view.spectateSlot && pairs.has(camera)) {
    for (const key of ['recoilPitch', 'recoilYaw', 'spreadRad', 'eyeHeight'] as const) {
      view.view[key] = mix(view.view[key], b.view[key], t)
    }
  }
  return { view, events }
}

/** Validates untrusted data and returns a normalized copy with a fixed key order, or throws. */
export type Parser<T> = (value: unknown) => T

export function numeric(min: number, max: number): Parser<number> {
  return (value) => {
    if (typeof value !== 'number' || !(value >= min && value <= max)) throw new TypeError('Number out of range')
    return value + 0 // JSON has no negative zero.
  }
}

export function integer(min: number, max: number): Parser<number> {
  const number = numeric(min, max)
  return (value) => {
    if (!Number.isInteger(value)) throw new TypeError('Expected an integer')
    return number(value)
  }
}

export function list<T>(item: Parser<T>, min: number, max: number): Parser<T[]> {
  return (value) => {
    if (!Array.isArray(value) || value.length < min || value.length > max) throw new TypeError('Invalid list')
    return Array.from(value, item)
  }
}

export function shape<T extends object>(fields: { [K in keyof T]-?: Parser<T[K]> },
  optional: readonly (keyof T & string)[] = []): Parser<T> {
  const keys = Object.keys(fields) as (keyof T & string)[]
  return (value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Expected an object')
    if (Object.keys(value).some((key) => !Object.hasOwn(fields, key))) throw new TypeError('Unknown field')
    const result: Partial<T> = {}
    for (const key of keys) {
      const field: unknown = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined
      if (field === undefined && optional.includes(key)) continue
      result[key] = fields[key](field)
    }
    return result as T
  }
}

const u8 = integer(0, 0xff)
const u16 = integer(0, 0xffff)
const u32 = integer(0, 0xffffffff)
const slot = integer(0, layout.maxSlots - 1)
const optionalSlot: Parser<number> = (value) => value === layout.none ? layout.none : slot(value)
const lastWeapon = params.weapons.length - 1
const weapon = integer(0, lastWeapon)
// Rust sends centimetres as i16. Local floats are inside the map, hence inside the same range.
const vector = (limit: number): Parser<Vec3> => {
  const parse = list(numeric(-limit, limit), 3, 3)
  return (value) => parse(value) as Vec3
}
const position = vector(327.68)

const parsePlayer = shape<Player>({
  slot, flags: u8, position, yaw: u16, pitch: integer(-0x7fff, 0x7fff), hp: integer(0, 100), weaponId: weapon,
  shotSeq: u8, kills: u8, deaths: u8,
})

const parseView = shape<GameView>({
  header: shape<GameView['header']>({
    flags: u8, tick: u32, ackSeq: u32, phase: integer(layout.phase.live, layout.phase.matchEnd),
    roundNo: integer(1, 0xff), scoreAtk: u8, scoreDef: u8, phaseTicksLeft: u16,
    bombState: integer(0, layout.bombState.exploded), bombSlot: optionalSlot, bombPosition: position,
    plantProgress: u8, defuseProgress: u8, winner: integer(0, layout.winner.def),
    reason: integer(0, layout.reason.defuse), localSlot: slot, epoch: u8,
  }),
  players: (value) => {
    const players = list(parsePlayer, 0, layout.maxSlots)(value)
    if (new Set(players.map((p) => p.slot)).size !== players.length) throw new TypeError('Duplicate player slot')
    return players
  },
  local: shape<GameView['local']>({
    position, velocity: vector(1024), spray: numeric(0, 1e6), money: u16, armor: integer(0, 100), crouchTicks: u8,
    primaryId: (value) => value === layout.none ? layout.none : weapon(value),
    magPrimary: u8, reservePrimary: u8, magPistol: u8, reservePistol: u8, fireCd: u8, reloadLeft: u8, switchLeft: u8,
    shotCounter: u16, prevButtons: u16,
  }),
  view: shape<GameView['view']>({
    recoilPitch: numeric(-1e3, 1e3), recoilYaw: numeric(-1e3, 1e3), spreadRad: numeric(0, 1e3), eyeHeight: numeric(0, 10),
    noiseLevel: u8, interact: integer(0, layout.interact.pickup), spectateSlot: optionalSlot,
  }),
})

const kinds = layout.eventKind
const eventKinds = new Set<number>(Object.values(kinds))
const parseEventFields = shape<GameEvent>({
  kind: u8, slotA: optionalSlot, slotB: optionalSlot, arg: u8, position, tickLo: u16, source: position,
}, ['source'])
const parseEvent: Parser<GameEvent> = (value) => {
  const event = parseEventFields(value)
  const { kind, arg } = event
  const weaponId = kind === kinds.kill ? arg & 0x7f
    : kind === kinds.shot || kind === kinds.dryFire || kind === kinds.reloadStart ? arg : 0
  if (!eventKinds.has(kind) || weaponId > lastWeapon ||
      (kind === kinds.phaseChange && arg > layout.phase.matchEnd)) throw new TypeError('Invalid event')
  return event
}

const atMs = numeric(0, reelLimits.durationMs)
const parseFields = shape<Reel>({
  durationMs: atMs,
  frames: list(shape<Reel['frames'][number]>({ atMs, view: parseView }), 1, reelLimits.frames),
  events: list(shape<Reel['events'][number]>({ atMs, event: parseEvent }), 0, reelLimits.events),
})

/** Checks an untrusted reel strictly enough for the renderer, audio and HUD. Throws on any violation. */
export function parseReel(value: unknown): Reel {
  const reel = parseFields(value)
  const { frames, events, durationMs } = reel
  const first = frames[0].view.header
  frames.forEach(({ atMs: at, view: { header } }, i) => {
    const previous = frames[i - 1]
    if (!validSnapshotFlags(header.flags, header.phase, true) ||
        at !== (header.tick - first.tick) * msPerTick || header.roundNo !== first.roundNo ||
        header.epoch !== first.epoch || header.localSlot !== first.localSlot ||
        (previous && (at <= previous.atMs || header.phase < previous.view.header.phase))) {
      throw new TypeError('Inconsistent reel timeline')
    }
  })
  if (frames[frames.length - 1].atMs !== durationMs ||
      events.some(({ atMs: at }, i) => at > durationMs || (i > 0 && at < events[i - 1].atMs))) {
    throw new TypeError('Inconsistent reel timeline')
  }
  return freeze(reel)
}
