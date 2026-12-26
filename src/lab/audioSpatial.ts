import { gunfire, reloadLatch, wall } from '../audio/cues'
import type { Vec3 } from '../game/layout'
import { mapData, params } from '../game/sim'

export const OCCLUDED_GAIN = wall.gain
export const OCCLUDED_HZ = wall.hz
export const EAR_HEIGHT = params.move.eye
export const MUZZLE_HEIGHT = 1.25

export interface Emitter { id: string; label: string; clip: 'report.wav' | 'latch.wav'; rate: number; gain: number; radius: number }

/** The recorded layer of each sound. The match adds synthesized layers on top. */
export const emitters: Emitter[] = [
  ...[3, 4, 1, 2].map((id): Emitter => ({
    id: 'shot-' + id, label: params.weapons[id].name + ' shot', clip: 'report.wav',
    rate: gunfire[id].rate, gain: gunfire[id].weight, radius: params.weapons[id].noiseRadius,
  })),
  { id: 'reload', label: 'Reload latch', clip: 'latch.wav', rate: reloadLatch.rate, gain: reloadLatch.weight, radius: params.noise.reloadRadius },
]

export interface Spot { x: number; z: number }
export interface Placement {
  distance: number
  /** Degrees clockwise from where the listener faces, -180 to 180. */
  bearing: number
  pan: number
  /** Distance falloff alone. */
  falloff: number
  /** Everything the game applies as gain. */
  gain: number
  audible: boolean
  clear: boolean
}

export const ear = (spot: Spot): Vec3 => [spot.x, EAR_HEIGHT, spot.z]
export const muzzle = (spot: Spot): Vec3 => [spot.x, MUZZLE_HEIGHT, spot.z]

/** Mirrors the pan and falloff in audio/sfx.ts. soundStage.test.ts compares the two.
 *  Yaw is the match convention: 0 faces north (-z), positive turns left. */
export function place(listener: Spot, yaw: number, source: Spot, radius: number, clear: boolean): Placement {
  const dx = source.x - listener.x
  const dz = source.z - listener.z
  const distance = Math.hypot(dx, dz)
  const right = dx * Math.cos(yaw) - dz * Math.sin(yaw)
  const ahead = -dx * Math.sin(yaw) - dz * Math.cos(yaw)
  const falloff = 1 / (1 + distance * 2 / radius)
  return {
    distance, falloff, clear, audible: distance <= radius,
    bearing: Math.atan2(right, ahead) * 180 / Math.PI,
    pan: Math.max(-1, Math.min(1, right / Math.max(0.1, distance))),
    gain: falloff * (clear ? 1 : OCCLUDED_GAIN),
  }
}

const margin = 0.45
/** A spot where someone could stand on the ground. */
export function standable({ x, z }: Spot) {
  const [west, east, north, south] = mapData.bounds
  if (!(x >= west + margin && x <= east - margin && z >= north + margin && z <= south - margin)) return false
  return !mapData.solids.some(({ min, max }) => max[1] > 0.2 && min[1] < EAR_HEIGHT &&
    x > min[0] - margin && x < max[0] + margin && z > min[2] - margin && z < max[2] + margin)
}

/** Keeps a preferred spot if the current map allows it, otherwise finds the closest one that works. */
export function nearestSpot(wanted: Spot): Spot {
  if (standable(wanted)) return wanted
  for (let radius = 0.5; radius < 60; radius += 0.5) {
    for (let step = 0; step < 24; step++) {
      const angle = step / 24 * 2 * Math.PI
      const spot = { x: wanted.x + Math.cos(angle) * radius, z: wanted.z + Math.sin(angle) * radius }
      if (standable(spot)) return spot
    }
  }
  return wanted
}

export function direction(bearing: number) {
  const side = Math.abs(bearing)
  if (side < 12) return 'ahead'
  if (side > 168) return 'behind'
  return Math.round(side) + '° ' + (bearing < 0 ? 'left' : 'right')
}
