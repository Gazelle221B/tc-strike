import { Matrix4, Mesh, MeshStandardMaterial, Scene } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { buildWeapon, reach, worldWeapon } from '../render/armory'
import { Forge } from '../render/armoryGeometry'
import { Casings, cycleAction } from '../render/cycle'

describe('the equipment rack and player view use the same meshes', () => {
  it.each(reach.map((distance, id) => ({ distance, id })))('keeps weapon $id finite and its effects on the muzzle', ({ id, distance }) => {
    const material = new MeshStandardMaterial()
    const { model, clip, slide } = buildWeapon(id, material)
    expect(Boolean(clip && slide)).toBe(id !== 0)
    let triangles = 0
    let front = Infinity
    for (const mesh of model.children) {
      expect(mesh).toBeInstanceOf(Mesh)
      const g = (mesh as Mesh).geometry
      const points = g.getAttribute('position')
      expect(g.getIndex()!.count % 3).toBe(0)
      expect(points.count).toBeGreaterThan(0)
      for (const key of ['position', 'normal', 'color', 'uv', 'epSurface', 'epEdges']) {
        const a = g.getAttribute(key)
        expect(a.count).toBe(points.count)
        expect(a.array.every(Number.isFinite)).toBe(true)
      }
      expect(g.getIndex()!.array.every(i => i < points.count)).toBe(true)
      triangles += g.getIndex()!.count / 3
      if (mesh === model.children[0] || mesh === slide) {
        g.computeBoundingBox()
        front = Math.min(front, g.boundingBox!.min.z)
      }
      g.dispose()
    }
    expect(front).toBeCloseTo(-distance, 0)
    expect(triangles).toBeLessThan(40000)
    const world = new Forge()
    worldWeapon(world, id)
    const distant = world.geometry()
    expect(distant.getIndex()!.count / 3).toBeLessThan(5500)
    distant.dispose()
    material.dispose()
  })
})

describe('shot presentation', () => {
  it('locks the empty slide, closes on reload and settles the bolt after the shot', () => {
    const m = new Mesh()
    cycleAction(m, 1, 30, false, 0, false)
    expect(m.position.z).toBe(41)
    cycleAction(m, 1, 140, false, 0, false)
    expect(m.position.z).toBe(0)
    cycleAction(m, 1, 500, true, 0.36, false)
    expect(m.position.z).toBe(41)
    cycleAction(m, 1, 750, true, 0.87, false)
    expect(m.position.z).toBe(0)
    cycleAction(m, 4, 352, false, 0, false)
    expect(m.rotation.z).toBeGreaterThan(0.8)
    expect(m.position.z).toBe(78)
    cycleAction(m, 4, 780, false, 0, false)
    expect(m.position.lengthSq()).toBe(0)
    expect(m.rotation.z).toBe(0)
    for (const id of [1, 2, 3, 4]) {
      cycleAction(m, id, id === 4 ? 350 : 30, false, 0, true)
      expect(m.position.lengthSq()).toBe(0)
    }
  })

  it('emits one case per shot and clears the pool on a reset, scope or reduced motion', () => {
    const scene = new Scene()
    const cases = new Casings(scene, new MeshStandardMaterial())
    const matrix = new Matrix4().makeScale(0.001, 0.001, 0.001)
    const visible = () => scene.children.filter(v => v.visible)
    const frame = (time: number, shot: number, hide = false) => cases.update(time, shot, 3, matrix, hide)
    frame(0, -Infinity)
    frame(64, 64)
    expect(visible()).toHaveLength(0)
    frame(84, 64)
    const x = visible()[0].position.x
    frame(100, 64)
    expect(visible()).toHaveLength(1)
    expect(visible()[0].position.x).toBeLessThan(x)
    frame(210, 182)
    expect(visible()).toHaveLength(2)
    frame(230, 182, true)
    frame(242, 182)
    expect(visible()).toHaveLength(0)
    frame(300, 280)
    cases.reset()
    frame(310, -Infinity)
    expect(visible()).toHaveLength(0)
    frame(352, 330)
    frame(725, 330)
    expect(visible()).toHaveLength(0)
  })
})
