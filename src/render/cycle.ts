import { Mesh, Vector3 } from 'three/webgpu'
import type { Material, Matrix4, Object3D, Scene } from 'three/webgpu'
import { bolt, boltCycle, magazine, rackPull, ramp } from '../game/handling'
import { Forge } from './armoryGeometry'
import { Smith, shade } from './armoryParts'

/** The slide stop leaves room for a short rearward tug to release it. */
export function cycleAction(action: Object3D, id: number, age: number, empty: boolean, reload: number, reduced: boolean) {
  if (id === 4) {
    const bolt = boltCycle(age, empty, reload)
    poseAction(action, id, reduced ? 0 : bolt.open, reduced ? 0 : bolt.lift)
    return
  }
  const pull = empty && !reduced ? rackPull(reload) : 0
  const latch = id === 1 && empty && (reduced || age > 21)
    ? 0.76 * (1 - ramp(reload, magazine.pull, magazine.closed)) : 0
  const shot = reduced ? 0 : ramp(age, 0, 22) - ramp(age, 33, id === 2 ? 74 : 92)
  poseAction(action, id, Math.max(shot, id === 1 ? latch + 0.24 * pull : pull))
}

export function poseAction(action: Object3D, id: number, open: number, lift = 0) {
  const travel = id === 1 ? 41 : id === 2 ? 32 : id === 3 ? 46 : 78
  // Rotate about the centre of the breech, not the grip origin.
  action.rotation.z = lift
  action.position.set(14 * Math.sin(lift), 14 * (1 - Math.cos(lift)), travel * open)
}

/** Six recyclable camera-space casings cover sustained Vesper fire at the lowest supported frame rate. */
export class Casings {
  private readonly pool
  private index = 0
  private emittedAt = -Infinity

  constructor(scene: Scene, material: Material) {
    const forge = new Forge()
    const s = new Smith(forge, false).coat('steel')
    s.lathe(0xe5b36c, [[-12, 8.8], [-9, 9], [-6, 11.3], [8, 11.6], [9, 9], [10, 9], [10.5, 12],
      [12, 12], [12, 5]], 0, 0, 10)
    s.lathe(shade, [[-11.8, 7], [-12.1, 7]], 0, 0, 10)
    forge.tube(0x936035, 0, 12, 4.9, 0.36, 0, 8)
    const geometry = forge.geometry()
    this.pool = Array.from({ length: 6 }, () => {
      const mesh = new Mesh(geometry, material)
      mesh.visible = false
      scene.add(mesh)
      return { mesh, start: new Vector3(), velocity: new Vector3(), born: -Infinity }
    })
  }

  reset() {
    this.emittedAt = -Infinity
    for (const item of this.pool) {
      item.born = -Infinity
      item.mesh.visible = false
    }
  }

  update(now: number, shot: number, weapon: number, matrix: Matrix4, suppressed: boolean) {
    const born = shot + (weapon === 4 ? bolt.eject : 18)
    if (suppressed) {
      this.reset()
      if (now >= born) this.emittedAt = shot
      return
    }
    if (weapon && shot !== this.emittedAt && now >= born && now - born < 140) {
      this.emittedAt = shot
      const item = this.pool[this.index++ % this.pool.length]
      const phase = Math.sin(this.index * 12.21)
      item.born = born
      item.start.set(weapon === 1 ? -13 : -27, weapon === 1 ? 36 : 26,
        weapon === 1 ? -74 : weapon === 4 ? -63 : -88).applyMatrix4(matrix)
      item.velocity.set(-1.77 + 0.18 * phase, (weapon === 4 ? 0.87 : 0.22) + 0.17 * phase, 0.33 + 0.1 * phase)
      item.mesh.scale.set(0.001, 0.001, weapon === 4 ? 0.0019 : weapon === 3 ? 0.00155 : 0.001)
    }
    for (const { mesh, start, velocity, born: at } of this.pool) {
      const t = (now - at) / 1000
      mesh.visible = t >= 0 && t < 0.36
      if (!mesh.visible) continue
      mesh.position.copy(start).addScaledVector(velocity, t)
      mesh.position.y -= 4.905 * t * t
      mesh.rotation.set(t * 30.5, t * 51.3, t * 11.2)
    }
  }
}
