import type { Vec3 } from '../game/layout'

/** Pure rules of the Live Range drill: where drones appear, what counts as a hit and what it is worth. */

export const RUN_SECONDS = 30
export const HOLD_SECONDS = 3
/** Half the outline of the drone. The model is built to this radius, so what you see is what you hit. */
export const SHELL_RADIUS = 0.34
/** Time a drone needs to leave cover, and to return to it. */
const RISE = 0.24
const LEAVE = 0.3
/** Nobody reacts faster than this, so it already earns the full speed bonus. */
const PERFECT = 0.25

export const points = { shell: 100, core: 50, speed: 100, miss: 5, streakStep: 0.1, streakMax: 10 } as const

export interface Stage { name: string; brief: string; from: number; drones: number; window: number; roam: number; gap: number }
export const stages: readonly Stage[] = [
  { name: 'Peek', brief: 'Drones break cover and hold', from: 0, drones: 1, window: 1.9, roam: 0, gap: 0.3 },
  { name: 'Shift', brief: 'Drones keep moving', from: 10, drones: 2, window: 1.8, roam: 2.5, gap: 0.32 },
  { name: 'Pressure', brief: 'Faster drones, shorter windows', from: 20, drones: 2, window: 1.35, roam: 1.7, gap: 0.2 },
]

interface Spot {
  id: string
  /** Fully behind collision from anywhere on the firing line. */
  hidden: Vec3
  shown: Vec3
  /** Far end of the patrol in moving stages. */
  roam: Vec3
  /** Height of the arc between hidden and shown, for drones that hop over an edge. */
  arc?: number
  from?: number
}

/** All cover is the real collision of Mist Yard's east lane. */
export const spots: readonly Spot[] = [
  { id: 'crate-top', hidden: [21, 0.8, 4.2], shown: [20.7, 1.95, 4.2], roam: [21.7, 2.05, 4.2] },
  { id: 'crate-east', hidden: [21.2, 0.75, 4.2], shown: [22.75, 1.15, 4.2], roam: [24.1, 1.3, 4.2] },
  { id: 'crate-west', hidden: [20.8, 0.75, 4.2], shown: [19.2, 1.2, 4.2], roam: [18.8, 1.9, 4.2] },
  { id: 'gate', hidden: [21.9, 1.5, -3.7], shown: [23.8, 1.5, -3.7], roam: [25.1, 1.6, -3.7] },
  { id: 'barrier', hidden: [25.6, 0.45, 10.62], shown: [24.9, 1.55, 10.5], roam: [25.4, 1.95, 10.5] },
  { id: 'roof', hidden: [16.7, 3.4, 2], shown: [19.6, 3.05, 2], roam: [21, 2.7, 2], arc: 2.1 },
  { id: 'seawall', hidden: [26.6, 4.1, 0.8], shown: [24.5, 3.05, 0.8], roam: [23.1, 2.75, 0.8], arc: 2, from: 10 },
  { id: 'staging', hidden: [21.4, 1.4, -6.5], shown: [24.4, 1.4, -6.5], roam: [25.1, 1.7, -6.5], from: 10 },
  { id: 'depot', hidden: [23.8, 0.75, -10.8], shown: [23.9, 1.95, -10.8], roam: [24.7, 2.05, -10.8], from: 20 },
]

export interface Drone {
  id: number
  slot: number
  spot: Spot
  phase: 'rise' | 'up' | 'leave'
  position: Vec3
  /** Position one tick earlier, for render interpolation. */
  before: Vec3
  born: number
  /** First moment the core was visible from the player's eye. Reaction and the window start here. */
  seen?: number
  leftAt?: number
  exit: Vec3
  window: number
  period: number
}

export interface Mark { at: number; reaction: number; result: 'core' | 'shell' | 'escaped' }
export interface Hit { drone: Drone; core: boolean; point: Vec3; reaction: number; points: number; streak: number }
export interface Tally { score: number; shots: number; hits: number; cores: number; escaped: number; streak: number; bestStreak: number }
export interface Summary extends Tally { accuracy?: number; coreRate?: number; reaction?: number; marks: Mark[] }

/**
 * What each weapon can physically do in 30 seconds. The Longbow's bolt takes 1.5 s, so it faces one drone
 * at a time with longer windows. `scale` sets the rank thresholds. Bests are kept per weapon.
 */
const handicap: Record<number, { pace: number; drones: number; scale: number }> = {
  1: { pace: 1, drones: 2, scale: 0.75 }, 2: { pace: 1, drones: 2, scale: 1 },
  3: { pace: 1, drones: 2, scale: 1 }, 4: { pace: 1.55, drones: 1, scale: 0.28 },
}

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const ease = (t: number) => t * t * (3 - 2 * t)
const clamp = (value: number) => Math.min(1, Math.max(0, value))

export function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = state + 0x6d2b79f5 >>> 0
    let t = Math.imul(state ^ state >>> 15, state | 1)
    t ^= t + Math.imul(t ^ t >>> 7, t | 61)
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

/** Closest approach of a bullet that stopped at `impact` to a sphere, or undefined if it never got there. */
export function strike(eye: Vec3, impact: Vec3, center: Vec3) {
  const direction = impact.map((value, i) => value - eye[i])
  const length = Math.hypot(...direction)
  if (length === 0) return undefined
  const along = direction.reduce((sum, value, i) => sum + value / length * (center[i] - eye[i]), 0)
  // Impacts arrive in whole centimetres.
  if (along <= 0 || along > length + 0.02) return undefined
  const point = eye.map((value, i) => value + direction[i] / length * along) as Vec3
  return { along, point, offset: Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]) }
}

export const multiplier = (streak: number) => 1 + points.streakStep * Math.min(points.streakMax, streak)

/** `streak` counts the drones downed in a row before this one. */
export function worth(core: boolean, reaction: number, window: number, streak: number) {
  const speed = points.speed * (1 - clamp((reaction - PERFECT) / (window - PERFECT)))
  return Math.round((points.shell + (core ? points.core : 0) + speed) * multiplier(streak))
}

export const ranks = [
  { name: 'Deckhand', from: 0 }, { name: 'Rigger', from: 2500 }, { name: 'Bosun', from: 5500 },
  { name: 'Pilot', from: 9000 }, { name: 'Harbormaster', from: 13000 },
] as const

export function rankFor(score: number, weapon: number) {
  const { scale } = handicap[weapon]
  let index = 0
  while (index + 1 < ranks.length && score >= ranks[index + 1].from * scale) index++
  const next = ranks[index + 1]
  return { index, name: ranks[index].name, next: next && { name: next.name, needs: Math.ceil(next.from * scale) - score } }
}

export const stageAt = (time: number) => stages.findLastIndex((stage) => time >= stage.from)

export class Drill {
  readonly drones: Drone[] = []
  readonly marks: Mark[] = []
  readonly tally: Tally = { score: 0, shots: 0, hits: 0, cores: 0, escaped: 0, streak: 0, bestStreak: 0 }
  private readonly random: () => number
  private readonly limits: typeof handicap[number]
  private nextAt = 0.25
  private lastSpot = ''
  private spawned = 0

  constructor(seed: number, weapon: number, private readonly coreRadius: number,
    private readonly visible: (from: Vec3, to: Vec3) => boolean) {
    this.random = random(seed)
    this.limits = handicap[weapon]
  }

  /** Advances one tick. Returns the drones that got away. */
  step(time: number, eye: Vec3): Drone[] {
    const escaped: Drone[] = []
    for (let i = this.drones.length - 1; i >= 0; i--) {
      const drone = this.drones[i]
      drone.before = drone.position
      if (drone.phase === 'leave') {
        const t = (time - drone.leftAt!) / LEAVE
        if (t >= 1) this.drones.splice(i, 1)
        else drone.position = this.path(drone.spot, drone.exit, 1 - ease(clamp(t)))
        continue
      }
      const { shown, roam } = drone.spot
      const risen = (time - drone.born) / RISE
      if (risen < 1) drone.position = this.path(drone.spot, shown, ease(clamp(risen)))
      else {
        drone.phase = 'up'
        drone.position = drone.period
          ? mix(shown, roam, (1 - Math.cos((time - drone.born - RISE) / drone.period * 2 * Math.PI)) / 2) : shown
      }
      if (drone.seen === undefined && this.visible(eye, drone.position)) drone.seen = time
      // A drone that never became visible still leaves, but costs nothing.
      const limit = (drone.seen ?? drone.born + RISE) + drone.window
      if (time < limit) continue
      drone.phase = 'leave'
      drone.leftAt = time
      drone.exit = drone.position
      this.nextAt = Math.max(this.nextAt, time + 0.15)
      if (drone.seen === undefined) continue
      this.tally.escaped++
      this.tally.streak = 0
      this.marks.push({ at: drone.seen, reaction: drone.window, result: 'escaped' })
      escaped.push(drone)
    }
    this.spawn(time, eye)
    return escaped
  }

  /** Resolves one bullet against every exposed drone. The nearest one stops it. */
  fire(eye: Vec3, impact: Vec3, time: number): Hit | undefined {
    const { tally } = this
    tally.shots++
    let best: { drone: Drone; along: number; point: Vec3; offset: number } | undefined
    for (const drone of this.drones) {
      if (drone.phase === 'leave') continue
      const result = strike(eye, impact, drone.position)
      if (result && result.offset <= SHELL_RADIUS && (!best || result.along < best.along)) best = { drone, ...result }
    }
    if (!best) {
      tally.score = Math.max(0, tally.score - points.miss)
      return undefined
    }
    const { drone, point, offset } = best
    const core = offset <= this.coreRadius
    // The shell can be hit a moment before its centre clears cover.
    const seen = drone.seen ?? drone.born
    const reaction = time - seen
    const earned = worth(core, reaction, drone.window, tally.streak)
    tally.hits++
    if (core) tally.cores++
    tally.streak++
    tally.bestStreak = Math.max(tally.bestStreak, tally.streak)
    tally.score += earned
    this.marks.push({ at: seen, reaction, result: core ? 'core' : 'shell' })
    this.drones.splice(this.drones.indexOf(drone), 1)
    this.nextAt = Math.max(this.nextAt, time + stages[stageAt(time)].gap * (0.8 + 0.5 * this.random()))
    return { drone, core, point, reaction, points: earned, streak: tally.streak }
  }

  /** Pausing clears the lane, so a frozen frame can never be studied for points. */
  interrupt(time: number) {
    this.drones.length = 0
    this.tally.streak = 0
    this.nextAt = time + 0.25
  }

  summary(): Summary {
    const { shots, hits, cores } = this.tally
    const times = this.marks.filter((mark) => mark.result !== 'escaped').map((mark) => mark.reaction).sort((a, b) => a - b)
    const middle = times.length >> 1
    return {
      ...this.tally, marks: [...this.marks].sort((a, b) => a.at - b.at),
      accuracy: shots ? hits / shots : undefined, coreRate: hits ? cores / hits : undefined,
      reaction: times.length ? times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2 : undefined,
    }
  }

  private path(spot: Spot, to: Vec3, t: number): Vec3 {
    const point = mix(spot.hidden, to, t)
    if (spot.arc) point[1] += spot.arc * 4 * t * (1 - t)
    return point
  }

  private spawn(time: number, eye: Vec3) {
    const stage = stages[stageAt(time)]
    const active = this.drones.filter((drone) => drone.phase !== 'leave').length
    // A drone launched in the last moments could not be answered.
    if (time < this.nextAt || active >= Math.min(stage.drones, this.limits.drones) || time > RUN_SECONDS - 0.7) return
    const free = spots.filter((spot) => (spot.from ?? 0) <= time && spot.id !== this.lastSpot &&
      !this.drones.some((drone) => drone.spot === spot) && this.visible(eye, spot.shown) && !this.visible(eye, spot.hidden))
    if (!free.length) return
    const spot = free[Math.floor(this.random() * free.length)]
    this.lastSpot = spot.id
    const used = new Set(this.drones.map((drone) => drone.slot))
    let slot = 0
    while (used.has(slot)) slot++
    this.drones.push({
      id: this.spawned++, slot, spot, phase: 'rise', position: spot.hidden, before: spot.hidden, exit: spot.shown, born: time,
      window: stage.window * this.limits.pace, period: stage.roam && stage.roam * (0.9 + 0.2 * this.random()),
    })
    this.nextAt = time + 0.45
  }
}
