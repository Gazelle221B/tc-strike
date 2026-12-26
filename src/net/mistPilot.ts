import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'
import { decodeAngles, quantizePitch, quantizeYaw } from '../game/input'
import { layout } from '../game/layout'
import type { GameView, Vec3 } from '../game/layout'

interface Waypoint { id: string; x: number; z: number; neighbors: string[] }
const waypoints: Waypoint[] = (JSON.parse(mapJson) as { waypoints?: Waypoint[] }).waypoints ?? []
const { buttons: b, playerFlags: flags, phase: phases } = layout

type Sight = (from: Vec3, to: Vec3) => boolean
export interface PilotInput { buttons: number; yaw: number; pitch: number }

const nearest = (x: number, z: number) => waypoints.reduce<Waypoint | undefined>((best, w) =>
  !best || Math.hypot(w.x - x, w.z - z) < Math.hypot(best.x - x, best.z - z) ? w : best, undefined)

function route(from: Waypoint, to: Waypoint) {
  const previous = new Map<string, Waypoint | undefined>([[from.id, undefined]])
  const queue = [from]
  for (const at of queue) {
    if (at === to) break
    for (const id of at.neighbors) {
      const next = waypoints.find((w) => w.id === id)
      if (!next || previous.has(id)) continue
      previous.set(id, at)
      queue.push(next)
    }
  }
  const path: Waypoint[] = []
  for (let at: Waypoint | undefined = previous.has(to.id) ? to : undefined; at; at = previous.get(at.id)) path.unshift(at)
  return path
}

/** Scripted inputs for a demo peer: walk to the enemy side and shoot whoever is visible. */
export class Pilot {
  private path: Waypoint[] = []
  private round = -1
  private steps = 0
  private stuck = 0
  private last: Vec3 = [0, 0, 0]

  constructor(private readonly slot: number, private readonly sight: Sight) {}

  next(view: GameView): PilotInput {
    this.steps++
    const me = view.players.find((p) => p.slot === this.slot)
    if (!me || !(me.flags & flags.alive)) return { buttons: 0, yaw: 0, pitch: 0 }
    const { yaw, pitch } = decodeAngles(me.yaw, me.pitch)
    const aim = { yaw: me.yaw, pitch: quantizePitch(pitch) }
    const at = view.local.position
    if (view.header.roundNo !== this.round) {
      this.round = view.header.roundNo
      this.path = []
    }
    if (view.header.phase !== phases.live && view.header.phase !== phases.bombPlanted) return { buttons: 0, ...aim }

    const eye: Vec3 = [at[0], at[1] + view.view.eyeHeight, at[2]]
    const enemy = view.players
      .filter((p) => p.flags & flags.alive && (p.flags & flags.def) !== (me.flags & flags.def))
      .map((p) => ({ chest: [p.position[0], p.position[1] + 1.1, p.position[2]] as Vec3,
        distance: Math.hypot(p.position[0] - at[0], p.position[2] - at[2]) }))
      .sort((x, y) => x.distance - y.distance).find((p) => this.sight(eye, p.chest))
    if (enemy) {
      const [dx, dy, dz] = enemy.chest.map((value, i) => value - eye[i])
      const strafe = Math.floor(this.steps / 40) % 2 ? b.left : b.right
      return {
        buttons: strafe | (this.steps % 24 < 12 ? b.fire : 0),
        yaw: quantizeYaw(Math.atan2(-dx, -dz)), pitch: quantizePitch(Math.atan2(dy, Math.hypot(dx, dz))),
      }
    }

    if (!this.path.length) this.path = this.plan(at, Boolean(me.flags & flags.def))
    while (this.path.length && Math.hypot(this.path[0].x - at[0], this.path[0].z - at[2]) < 1) this.path.shift()
    const goal = this.path[0]
    const heading = goal ? Math.atan2(at[0] - goal.x, at[2] - goal.z) : yaw + 0.02
    this.stuck = Math.hypot(at[0] - this.last[0], at[2] - this.last[2]) < 0.01 ? this.stuck + 1 : 0
    this.last = at
    if (this.stuck > 96) {
      this.stuck = 0
      this.path = []
    }
    const sidestep = this.stuck > 24 ? b.jump | (this.steps & 64 ? b.left : b.right) : 0
    return { buttons: b.forward | sidestep, yaw: quantizeYaw(heading), pitch: 0 }
  }

  private plan(at: Vec3, defending: boolean) {
    const from = nearest(at[0], at[2])
    const goals = [defending ? 'atk_spawn' : 'def_spawn', 'mid_x', defending ? 'long_s' : 'a_site']
    const to = waypoints.find((w) => w.id === goals[Math.floor(this.steps / 64) % goals.length]) ?? waypoints[0]
    return from && to ? route(from, to) : []
  }
}
