import {
  BoxGeometry, Color, DynamicDrawUsage, IcosahedronGeometry, InstancedMesh, Mesh,
  MeshStandardMaterial, Object3D,
} from 'three/webgpu'
import type { Scene } from 'three/webgpu'
import { layout, shutterState } from '../game/layout'
import { mapData } from '../game/sim'
import { random, tone } from './yardKit'
import { breachSkin } from './yardTextures'

const lifetime = 420
const next = random(739)
// Both lips shed a few fragments. The middle of the firing line clears instantly.
const fragments = Array.from({ length: 20 }, (_, i) => ({
  side: i % 2 ? 1 : -1, x: next() - 0.5, y: next() * 0.18,
  vx: next() - 0.5, vy: next() * 0.86, vz: 0.25 + next() * 0.4,
  spin: (next() - 0.5) * 36, size: 0.02 + next() * 0.04,
}))

function panelMaterial(damaged: boolean) {
  const skin = breachSkin(damaged)
  // A little self-light keeps the stencilled instructions legible on the shaded side.
  return new MeshStandardMaterial({
    color: '#bdbdbd', map: skin, roughness: 0.7,
    emissive: '#ffffff', emissiveMap: skin, emissiveIntensity: 0.56,
  })
}

/** The snapshot owns visibility. Only the short-lived chips depend on a transition. */
export class Shutters {
  private readonly intact = panelMaterial(false)
  private readonly cracked = panelMaterial(true)
  private readonly box = new BoxGeometry()
  private readonly panels = (mapData.shutters ?? []).map(({ id, min, max }) => {
    const mesh = new Mesh(this.box, this.intact)
    mesh.name = 'shutter-' + id
    mesh.scale.set(max[0] - min[0], max[1] - min[1], max[2] - min[2])
    mesh.position.fromArray(min).addScaledVector(mesh.scale, 0.5)
    mesh.castShadow = mesh.receiveShadow = true
    return { mesh, min, max, openedAt: -Infinity }
  })
  private readonly chips = new InstancedMesh(new IcosahedronGeometry(1), new MeshStandardMaterial(),
    fragments.length * this.panels.length)
  private readonly transform = new Object3D()
  private lastTime = -Infinity

  constructor(scene: Scene) {
    for (const { mesh } of this.panels) scene.add(mesh)
    this.chips.name = 'shutter-chips'
    this.chips.instanceMatrix.setUsage(DynamicDrawUsage)
    const colors = [tone.concrete, tone.steelDark, tone.cream, tone.orange, tone.slate].map(hex => new Color(hex))
    for (let i = 0; i < this.chips.count; i++) this.chips.setColorAt(i, colors[i % colors.length])
    this.chips.frustumCulled = false
    this.chips.visible = false
    scene.add(this.chips)
  }

  update(flags: number, nowMs: number, reduced: boolean): void {
    const elapsed = nowMs - this.lastTime
    const animate = !reduced && !(flags & layout.snapshotFlags.fastForward) && elapsed >= 0 && elapsed <= lifetime
    this.lastTime = nowMs
    let count = 0
    for (let i = 0; i < this.panels.length; i++) {
      const panel = this.panels[i]
      const { mesh, min, max } = panel
      const state = shutterState(flags, i)
      if (!animate || state !== 2) panel.openedAt = -Infinity
      else if (mesh.visible) panel.openedAt = nowMs
      mesh.visible = state !== 2
      mesh.material = state === 1 ? this.cracked : this.intact

      const age = nowMs - panel.openedAt
      if (age >= lifetime) continue
      const t = age / 1000
      const part = this.transform
      for (const f of fragments) {
        const size = f.size * Math.min(1, (lifetime - age) / 110)
        part.position.set(mesh.position.x + f.x * (mesh.scale.x - 0.2) + f.vx * t,
          min[1] + f.y + f.vy * t - 4.9 * t * t,
          (f.side > 0 ? max[2] : min[2]) + f.side * (0.04 + f.vz * t))
        part.scale.set(size * 1.45, size * 0.6, size * 0.35)
        part.rotation.set(f.spin * t, f.x * 8, f.spin * (0.4 + t))
        part.updateMatrix()
        this.chips.setMatrixAt(count++, part.matrix)
      }
    }
    this.chips.visible = count > 0
    this.chips.count = count
    if (count) this.chips.instanceMatrix.needsUpdate = true
  }

  reset(): void {
    this.lastTime = -Infinity
    this.chips.visible = false
    this.chips.count = 0
    for (const panel of this.panels) {
      panel.openedAt = -Infinity
      panel.mesh.visible = true
      panel.mesh.material = this.intact
    }
  }

  dispose(): void {
    for (const { mesh } of this.panels) mesh.removeFromParent()
    this.box.dispose()
    for (const material of [this.intact, this.cracked]) {
      material.map?.dispose()
      material.dispose()
    }
    this.chips.removeFromParent()
    this.chips.dispose()
    this.chips.geometry.dispose()
    this.chips.material.dispose()
  }
}
