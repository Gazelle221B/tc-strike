import { afterEach, describe, expect, it, vi } from 'vitest'
import { InstancedMesh, Matrix4, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { worldMuzzle } from '../render/muzzle'
import { Effects } from '../render/fx'
import { reach } from '../render/armory'

afterEach(() => vi.unstubAllGlobals())

describe('viewmodel muzzle and world tracer alignment', () => {
  it.each([55, 74, 90, 110])('keeps the same screen position at %s degree world FOV during recoil', fov => {
    for (const aspect of [16 / 9, 9 / 16, 32 / 9]) {
      const world = new PerspectiveCamera(fov, aspect, 0.04, 160)
      const view = new PerspectiveCamera(54, aspect, 0.025, 10)
      world.position.set(17, 1.7, -24)
      world.rotation.set(-0.32, 1.73, 0, 'YXZ')
      world.updateMatrixWorld()
      for (const barrel of reach.slice(1)) for (const kick of [0, 0.05, 0.18]) {
        const pose = new Matrix4().makeRotationX(0.042 + kick)
        pose.scale(new Vector3(0.001, 0.001, 0.001)).setPosition(0.202, -0.179 + kick * 0.1, -0.425)
        const muzzle = new Vector3(0, 12, -barrel).applyMatrix4(pose)
        const before = muzzle.clone()
        const actual = worldMuzzle(muzzle, view, world)
        const a = actual.clone().project(world), b = muzzle.clone().project(view)
        expect(a.x).toBeCloseTo(b.x, 10)
        expect(a.y).toBeCloseTo(b.y, 10)
        expect(actual.clone().applyMatrix4(world.matrixWorldInverse).z).toBeCloseTo(muzzle.z, 10)
        expect(muzzle.equals(before)).toBe(true)
      }
    }
  })

  it('moves a local streak with the muzzle, preserves remote streaks and hit endpoints, and expires both', () => {
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({
      createRadialGradient: () => ({ addColorStop() {} }), fillRect() {},
    }) }) })
    const scene = new Scene(), view = new Scene(), camera = new PerspectiveCamera()
    const effects = new Effects(scene, view, '#ff0000', false)
    const local = new Vector3(0.2, -0.1, -0.8), remote = new Vector3(4, 1.3, -8)
    const target: [number, number, number] = [0, 1, -25]
    effects.shot(local, target, 100, true, false)
    effects.shot(remote, target, 100, false, false)
    const moved = new Vector3(0.22, -0.07, -0.78)
    effects.update(124, moved, true, [], '#ff0000', camera, () => true, undefined, moved)
    const mesh = scene.children.find((n): n is InstancedMesh => n instanceof InstancedMesh)!
    expect(mesh.count).toBe(2)
    const matrix = new Matrix4()
    const edge = (index: number, end: number) => {
      mesh.getMatrixAt(index, matrix)
      return new Vector3(0, end, 0).applyMatrix4(matrix)
    }
    expect(edge(0, -0.5).distanceTo(moved)).toBeLessThan(0.00001)
    expect(edge(1, -0.5).distanceTo(remote)).toBeLessThan(0.00001)
    expect(edge(0, 0.5).distanceTo(new Vector3(...target))).toBeLessThan(0.00001)
    expect(edge(1, 0.5).distanceTo(new Vector3(...target))).toBeLessThan(0.00001)
    expect(local.toArray()).toEqual([0.2, -0.1, -0.8])
    mesh.getMatrixAt(0, matrix)
    expect(new Vector3().setFromMatrixScale(matrix).x).toBeCloseTo(0.003)
    effects.update(160, moved, true, [], '#ff0000', camera, () => true, undefined, moved)
    expect(mesh.count).toBe(0)

    const near: [number, number, number] = [0, 0, -0.34]
    effects.shot(moved, near, 200, true, true)
    const next = new Vector3(4.3, 1.4, -8.15)
    effects.shot(remote, target, 200, false, false, true, true, p => p.copy(next))
    effects.update(220, moved, true, [], '#ff0000', camera, () => true, undefined, moved)
    const nearStart = edge(0, -0.5)
    expect(nearStart.z).toBeGreaterThan(near[2])
    expect(edge(0, 0.5).distanceTo(new Vector3(...near))).toBeLessThan(1e-6)
    const screen = nearStart.project(camera)
    const expected = moved.clone().project(camera)
    expect(screen.x).toBeCloseTo(expected.x, 6)
    expect(screen.y).toBeCloseTo(expected.y, 6)
    expect(edge(1, -0.5).distanceTo(next)).toBeLessThan(1e-6)
    expect(edge(1, 0.5).distanceTo(new Vector3(...target))).toBeLessThan(1e-6)
  })
})
