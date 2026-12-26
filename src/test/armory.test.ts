import { Group, Matrix4, Mesh, MeshStandardMaterial, Scene, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { buildWeapon, reach, worldWeapon } from '../render/armory'
import { Forge } from '../render/armoryGeometry'
import { Casings, cycleAction } from '../render/cycle'
import { handleWeapon } from '../render/handlingPose'
import { bolt, boltCycle, magazine, reloadDelay } from '../game/handling'
import { params } from '../game/sim'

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
      for (const morph of [...g.morphAttributes.position ?? [], ...g.morphAttributes.normal ?? []]) {
        expect(morph.count).toBe(points.count)
        expect(morph.array.every(Number.isFinite)).toBe(true)
      }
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
    expect(m.position.z).toBeCloseTo(31.16)
    cycleAction(m, 1, 750, true, magazine.pull, false)
    expect(m.position.z).toBe(41)
    cycleAction(m, 1, 750, true, 0.87, false)
    expect(m.position.z).toBe(0)
    cycleAction(m, 4, bolt.back, false, 0, false)
    expect(m.rotation.z).toBeGreaterThan(0.8)
    expect(m.position.z).toBe(78)
    cycleAction(m, 4, bolt.lock, false, 0, false)
    expect(m.position.lengthSq()).toBe(0)
    expect(m.rotation.z).toBe(0)
    for (const id of [1, 2, 3, 4]) {
      cycleAction(m, id, id === 4 ? 350 : 30, false, 0, true)
      expect(m.position.lengthSq()).toBe(0)
    }
  })

  it('keeps the hand on the bolt through the whole stroke, ejects once, then restores the firing grip', () => {
    const scene = new Scene(), material = new MeshStandardMaterial(), group = new Group()
    const rig = buildWeapon(4, material), cases = new Casings(scene, material)
    const visible = () => scene.children.filter(p => p.visible)
    for (let age = 0; age <= 1468; age += 5) {
      handleWeapon(rig, group, 4, age, false, 0, false)
      cases.update(age, 0, 4, new Matrix4(), age < 16)
      if (age >= bolt.grip && age <= bolt.lock) {
        const knob = new Vector3(76, -23, 38).applyQuaternion(rig.slide!.quaternion).add(rig.slide!.position)
        const glove = new Vector3(3, -50, -18).applyQuaternion(rig.strong.quaternion).add(rig.strong.position)
        expect(glove.distanceTo(knob)).toBeLessThan(1e-6)
      }
      expect(visible().length).toBe(age >= bolt.eject && age < bolt.eject + 360 ? 1 : 0)
    }
    expect(rig.strong.position.lengthSq()).toBe(0)
    expect(rig.strong.morphTargetInfluences).toEqual([0])
    expect(rig.slide!.position.lengthSq()).toBe(0)
  })

  it('holds the last Longbow shot open and leaves enough time to seat a replacement magazine', () => {
    const delay = reloadDelay(4, true, 0)
    expect(delay).toBeLessThan(params.weapons[4].reloadSec * 500)
    expect(boltCycle(1500, true, magazine.dryIn)).toMatchObject({ open: 1, hand: 0 })
    expect(boltCycle(1700, true, magazine.catch)).toMatchObject({ open: 1, hand: 1 })
    expect(boltCycle(1800, true, magazine.pull)).toMatchObject({ open: 0, hand: 1 })
    expect(boltCycle(2000, true, 1)).toEqual({ open: 0, lift: 0, hand: 0, roll: 0 })
  })

  it.each([1, 2, 3, 4])('separates empty and tactical reloads and keeps both cuffs on weapon %i', id => {
    const rig = buildWeapon(id, new MeshStandardMaterial()), group = new Group()
    function pose(empty: boolean, t: number) {
      handleWeapon(rig, group, id, 3000, empty, t, false)
      for (const sleeve of rig.sleeves) {
        const glove = sleeve.left ? rig.weak : rig.strong
        const wrist = sleeve.pivot.clone().applyQuaternion(glove.quaternion).add(glove.position)
        expect(wrist.distanceTo(sleeve.mesh.position)).toBeLessThan(1e-6)
        expect(sleeve.mesh.quaternion.length()).toBeCloseTo(1)
      }
    }
    // A change of magazine or grip must not teleport the wrist at the belt.
    const cuff = rig.sleeves.find(s => s.left)!
    const previous = new Vector3()
    for (const empty of [false, true]) {
      let longest = 0
      for (let i = 0; i <= 1000; i++) {
        group.position.setScalar(0)
        group.quaternion.identity()
        handleWeapon(rig, group, id, 3000, empty, i / 1000, false)
        const wrist = cuff.mesh.position
        if (i) longest = Math.max(longest, wrist.distanceTo(previous))
        previous.copy(wrist)
      }
      expect(longest).toBeLessThan(10)
    }
    pose(true, 0.21)
    expect(rig.spent!.visible).toBe(true)
    expect(rig.spent!.position.y).toBeLessThan(-50)
    expect(rig.clip!.visible).toBe(false)
    pose(true, 0.42)
    expect(rig.clip!.visible).toBe(true)
    expect(rig.clip!.position.y).toBeLessThan(-80)
    pose(true, magazine.dryIn)
    expect(rig.clip!.position.lengthSq()).toBe(0)
    pose(true, magazine.pull)
    if (rig.lever) expect(rig.lever.position.z).toBeGreaterThan(40)
    if (id !== 4) expect(rig.slide!.position.z).toBeGreaterThan(30)
    pose(true, magazine.closed)
    expect(rig.slide!.position.lengthSq()).toBe(0)
    for (let step = 0; step <= 100; step++) {
      pose(false, step / 100)
      expect(rig.spent!.visible).toBe(false)
      expect(rig.slide!.position.z).toBe(0)
      expect(rig.lever?.position.z ?? 0).toBe(0)
    }
    expect(rig.weak.position.lengthSq()).toBe(0)
    expect(rig.clip!.position.lengthSq()).toBe(0)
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
