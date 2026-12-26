import { layout, shutterState } from './layout'
import type { GameEvent, GameView, Vec3 } from './layout'
import { mapData, params } from './sim'
import type { FieldVisual } from '../render/field'

const { eventKind: k, playerFlags: flags } = layout
export const tools = ['scan', 'veil', 'anchor'] as const
export type Tool = typeof tools[number]
export const operation = (kind: number) => kind >= k.scan && kind <= k.disarm

export interface Intel {
  spent: Partial<Record<Tool, boolean>>
  exposed: boolean
  broken: boolean
  contacts: Vec3[]
}

export function tickAge(tick: number, stamp: number) {
  // A reliable event can arrive before the snapshot carrying its tick.
  const d = (tick - stamp) & 65535
  return d > 32767 ? 0 : d
}

const elapsed = (view: GameView, e: GameEvent) => tickAge(view.header.tick, e.tickLo) / params.tickRate

/** Reticle hint only for a visible, closed firing port. Replays and spectators never use this. */
export function shutterHint(eye: Vec3, yaw: number, pitch: number, bits: number, fields: readonly FieldVisual[],
  clear: (from: Vec3, to: Vec3) => boolean) {
  const panels = mapData.shutters
  const dz = -Math.cos(yaw) * Math.cos(pitch)
  if (!panels || Math.abs(dz) < .05) return 0
  for (let i = 0; i < panels.length; i++) {
    const damage = shutterState(bits, i)
    if (damage >= 2) continue
    const { min, max } = panels[i]
    const face = dz < 0 ? max[2] : min[2]
    const t = (face - eye[2]) / dz
    if (t < 0 || t > 16) continue
    const x = eye[0] - Math.sin(yaw) * Math.cos(pitch) * t
    const y = eye[1] + Math.sin(pitch) * t
    if (x < min[0] || x > max[0] || y < min[1] || y > max[1]) continue
    for (const field of fields) {
      if (field.kind !== 'veil') continue
      const dx = x - eye[0], dy = y - eye[1], depth = face - eye[2]
      const a = field.position[0] - eye[0], b = field.position[1] - eye[1], c = field.position[2] - eye[2]
      const u = Math.max(0, Math.min(1, (a * dx + b * dy + c * depth) / (t * t || 1)))
      if (Math.hypot(a - dx * u, b - dy * u, c - depth * u) <= field.radius) return 0
    }
    if (clear(eye, [x, y, face - Math.sign(dz) * .02])) return 2 - damage
  }
  return 0
}

/** State is indexed by charge, not delivery. Repeated join and migration packets are idempotent. */
export class Operations {
  private items = new Map<number, GameEvent>()
  private round = -1
  private epoch = -1
  private lastTick = -1

  reset() {
    this.items.clear()
    this.round = this.epoch = this.lastTick = -1
  }

  read(view: GameView, events: readonly GameEvent[], enemy: string, fields: FieldVisual[], broadcast = false): Intel {
    const h = view.header
    const intel: Intel = { spent: {}, contacts: [], exposed: false, broken: false }
    if (h.roundNo !== this.round || this.epoch !== h.epoch || h.phase === layout.phase.buy || h.tick < this.lastTick)
      this.items.clear()
    this.round = h.roundNo
    this.epoch = h.epoch
    this.lastTick = h.tick
    if (h.phase === layout.phase.buy) return intel
    const own = h.localSlot
    const team = (slot: number) => (view.players.find(p => p.slot === slot)?.flags ?? 0) & flags.def
    const side = team(own)
    for (const e of events) {
      if (!operation(e.kind) || e.slotA >= layout.maxSlots) continue
      const id = e.kind === k.reveal ? e.slotB : e.slotA
      const index = e.kind * 256 + id
      const older = this.items.get(index)
      if (!older || elapsed(view, older) >= elapsed(view, e)) this.items.set(index, e)
    }
    if (h.bombState === layout.bombState.planted) {
      fields.push({ kind: 'charge', position: h.bombPosition, radius: 0.76, color: '#ffa127',
        progress: 1 - h.phaseTicksLeft / (params.bomb.bombSec * params.tickRate) })
    }
    for (const e of this.items.values()) {
      const age = elapsed(view, e)
      const ally = side === team(e.slotA)
      const color = (broadcast ? !team(e.slotA) : ally) ? '#56f2d2' : enemy
      if (e.kind === k.reveal) {
        if (age < 1.05 && view.players.some(p => p.slot === e.slotB && p.hp > 0)) {
          // Never follow the target. This is the last sampled point.
          if (ally) intel.contacts.push(e.position)
          else if (e.slotB === own) intel.exposed = true
        }
        continue
      }
      if (e.kind === k.disarm) {
        if (e.slotA === own) intel.broken = age < 1.4
        continue
      }
      const tool = tools.find(t => k[t] === e.kind)
      if (!tool) continue
      if (e.slotA === own) intel.spent[tool] = true
      const [x, y, z] = e.position
      if (tool === 'scan' && age < 3) {
        fields.push({ kind: 'scan', color, position: [x, Math.max(0, y - 0.35), z], radius: 7, progress: Math.min(1, (age % 1) / 0.75) })
      } else if (tool === 'veil' && age < 6) {
        fields.push({ kind: 'veil', color, position: e.position, radius: 2.6, progress: age / 6 })
      } else if (tool === 'anchor' && !this.items.has(k.disarm * 256 + e.slotA)) {
        fields.push({ kind: 'anchor', color, position: [x, Math.max(0, y - 0.2), z],
          radius: ally ? 4.5 : 0.42, progress: (age % 2) / 2 })
      }
    }
    return intel
  }
}
