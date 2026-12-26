import { Box3, InstancedMesh, Mesh, Raycaster, Scene, Texture, Vector3 } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { layout } from '../game/layout'
import { mapData } from '../game/sim'
import { Shutters } from '../render/shutters'
import { Yard } from '../render/yardStructure'
import type { Atlas } from '../render/yardTextures'

// Node has no canvas. Keep real meshes, materials, map positions and ray intersections.
vi.mock('../render/yardTextures', () => ({ breachSkin: () => new Texture() }))

const openings = mapData.shutters!
function setup() {
  const scene = new Scene()
  const shutters = new Shutters(scene)
  const panels = openings.map(({ id }) => scene.getObjectByName('shutter-' + id) as Mesh)
  const chips = scene.getObjectByName('shutter-chips') as InstancedMesh
  return { scene, shutters, panels, chips }
}

describe('breakable firing shutters', () => {
  it('covers the full thickness of each insert until its second hit', () => {
    const { panels, shutters } = setup()
    expect(openings.map(o => o.id)).toEqual(['GA', 'ARCH'])
    const intact = panels[0].material
    for (const [i, { min, max }] of openings.entries()) {
      const mesh = panels[i]
      for (const state of [0, 1, 2]) {
        shutters.update(state << (2 + 2 * i), 0, true)
        expect(mesh.visible).toBe(state !== 2)
        expect(panels[1 - i].visible).toBe(true)
        expect(panels[1 - i].material).toBe(intact)
        if (state === 2) continue
        expect(mesh.material === intact).toBe(state === 0)
        expect(mesh.material).toMatchObject({ transparent: false, opacity: 1, depthWrite: true })
        const bounds = new Box3().setFromObject(mesh)
        expect(bounds.min.distanceTo(new Vector3(...min))).toBeLessThan(1e-6)
        expect(bounds.max.distanceTo(new Vector3(...max))).toBeLessThan(1e-6)
      }
    }
    shutters.dispose()
  })

  it('leaves exact straight and grazing sightlines, with four solid inner walls on both gates', () => {
    const atlas = new Proxy({} as Atlas, { get: () => [0, 0, 1, 1] })
    const yard = new Yard(mapData, atlas)
    const meshes = [yard.concrete, yard.ribs, yard.trim, yard.steel, yard.fixtures, yard.marks].map(batch => new Mesh(batch.build()))
    const between = (a: Vector3, b: Vector3) => {
      const direction = b.clone().sub(a).normalize()
      return new Raycaster(a.clone().addScaledVector(direction, -0.09), direction, 0, a.distanceTo(b) + 0.18)
        .intersectObjects(meshes, false)
    }
    for (const { min, max } of openings) {
      const mid = new Vector3(...min).lerp(new Vector3(...max), 0.5)
      for (const [front, back] of [[min[2], max[2]], [max[2], min[2]]]) {
        const a = mid.clone().setZ(front), b = mid.clone().setZ(back)
        expect(between(a, b)).toHaveLength(0)
        for (const [axis, edge, sign] of [['x', min[0], 1], ['x', max[0], -1], ['y', min[1], 1], ['y', max[1], -1]] as const) {
          const inside = a.clone()
          inside[axis] = edge + 0.001 * sign
          expect(between(inside, b)).toHaveLength(0)
          const outside = b.clone()
          outside[axis] = edge - 0.1 * sign
          const [hit] = between(a, outside)
          expect(hit.point[axis]).toBeCloseTo(edge, 5)
          expect(hit.point.z).toBeGreaterThan(min[2])
          expect(hit.point.z).toBeLessThan(max[2])
        }
      }
    }
    for (const mesh of meshes) mesh.geometry.dispose()
  })

  it('pools simultaneous and skipped hits, expires them and releases all scene objects', () => {
    const { scene, shutters, panels, chips } = setup()
    shutters.update(4, 0, false)
    shutters.update(40, 16, false)
    expect(panels.every(panel => !panel.visible)).toBe(true)
    expect(chips.visible).toBe(true)
    expect(chips.count).toBe(chips.instanceMatrix.count)
    shutters.update(40, 316, false)
    shutters.update(40, 516, false)
    expect(chips.visible).toBe(false)
    shutters.dispose()
    expect(scene.children).toHaveLength(0)
  })

  it('suppresses stale bursts across joins, resets, clock jumps, fast forward and reduced motion', () => {
    const { shutters, panels, chips } = setup()
    shutters.update(8, 500, false)
    expect(chips.visible).toBe(false)
    shutters.update(0, 510, false)
    shutters.update(8, 520, false)
    expect(chips.visible).toBe(true)
    shutters.reset()
    expect(chips.visible).toBe(false)
    expect(panels.every(panel => panel.visible)).toBe(true)
    shutters.update(8, 530, false)
    expect(chips.visible).toBe(false)
    for (const [time, reduced, flag] of [[0, false, 0], [1000, false, 0], [11, true, 0], [11, false, layout.snapshotFlags.fastForward]] as const) {
      shutters.update(0, 10, false)
      shutters.update(8 | flag, time, reduced)
      shutters.update(8, time + 1, false)
      expect(chips.visible).toBe(false)
      expect(panels[0].visible).toBe(false)
    }
    shutters.dispose()
  })
})
