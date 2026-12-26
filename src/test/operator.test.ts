import { Color, Mesh, Scene, SkinnedMesh, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { Operator, operatorKit } from '../render/operator'
import { heldJoints, reach, support } from '../render/armory'
import { bolt, magazine } from '../game/handling'
import { params } from '../game/sim'
import { ViewModel } from '../render/actors'
import { studioPose } from '../render/studio'
import type { Motion } from '../ui/Armory'

const player = (slot: number, flags: number = layout.playerFlags.alive) => ({
  slot, flags, position: [0, 0, 0], yaw: 0, pitch: 0, shotSeq: 0, weaponId: 1, hp: 100,
}) as GameView['players'][number]

it('selects three equipment signatures inside the same two drawables on either side', () => {
  const kit = operatorKit()
  const actors = Array.from({ length: 6 }, () => new Operator(kit))
  for (let slot = 0; slot < actors.length; slot++) {
    const actor = actors[slot]
    const p = player(slot, layout.playerFlags.alive | (slot >= 3 ? layout.playerFlags.def : 0))
    actor.pose(p, true, 100)
    const meshes: Mesh[] = []
    actor.root.traverse(node => { if (node instanceof Mesh) meshes.push(node) })
    expect(meshes).toHaveLength(2)
    const skin = meshes.find((node): node is SkinnedMesh => node instanceof SkinnedMesh)!
    const role = slot % 3
    const side = kit.uniforms[Number(slot >= 3)]
    expect(skin.geometry).toBe(side.ally[role])
    expect(skin.geometry.index).toBe(side.enemy[role].index)
    expect(skin.geometry.index).not.toBe(side.ally[(role + 1) % 3].index)
    expect(skin.geometry.index!.count / 3).toBeLessThan(16500)
    expect(skin.skeleton.bones).toHaveLength(18)
    const weapon = meshes[1] as SkinnedMesh
    expect(weapon.skeleton).toBe(skin.skeleton)
    expect(weapon.geometry.getAttribute('skinIndex').array.every(index => index < 18)).toBe(true)
    const joints = skin.geometry.getAttribute('skinIndex')
    expect(joints.array.every(index => index < skin.skeleton.bones.length)).toBe(true)
    const head = skin.skeleton.bones[1]
    const standing = head.position.y
    const geometry = skin.geometry
    actor.pose({ ...p, flags: p.flags | layout.playerFlags.crouched }, true, 200)
    expect(skin.geometry).toBe(geometry)
    expect(head.position.y).toBeLessThan(standing)
    actor.pose(p, false, 300)
    expect(skin.geometry).toBe(side.enemy[role])
  }
})

it('reacts to lost HP and restores a steady head within the original hit region', () => {
  const actor = new Operator(operatorKit()), p = player(2)
  const skull = (actor.root.children[0] as SkinnedMesh).skeleton.bones[1]
  actor.pose(p, false, 10)
  const neutral = skull.rotation.x
  p.hp -= 30
  actor.pose(p, false, 50)
  actor.pose(p, false, 95)
  expect(skull.rotation.x).toBeGreaterThan(neutral + 0.09)
  expect(skull.position.distanceTo(new Vector3(0, 1600, 0))).toBeLessThan(35)
  actor.pose(p, false, 248)
  expect(skull.rotation.x).toBeCloseTo(neutral)
  p.hp -= 30
  actor.pose(p, false, 265, false, true)
  actor.pose(p, false, 310, false, true)
  expect(skull.rotation.x).toBeCloseTo(neutral)
  actor.dispose()
})

it('falls from the actual pose once, releases the gun and never spawns bodies on a cut', () => {
  const actor = new Operator(operatorKit())
  const bones = (actor.root.children[0] as SkinnedMesh).skeleton.bones
  const head = bones[1], wrist = bones[heldJoints.weak]
  for (const crouched of [false, true]) for (let id = 0; id <= 4; id++) {
    actor.reset()
    expect(actor.down(0, 40)).toBe(false)
    const p = player(id)
    p.weaponId = id
    if (crouched) p.flags |= layout.playerFlags.crouched
    for (let f = 0; f <= 10; f++) {
      p.position[0] += 0.032
      actor.pose(p, false, f * 16)
    }
    const before = bones.map(b => b.position.clone())
    expect(actor.down(id, 180)).toBe(true)
    bones.forEach((b, i) => expect(b.position.distanceTo(before[i])).toBeLessThan(1e-6))
    expect(actor.muzzle(id, new Vector3())).toBeUndefined()
    let last = 0
    for (let t = 10; t < 700; t += 10) {
      if (!actor.down(id, 180 + t)) break
      last = t
      expect(head.position.y).toBeGreaterThan(135)
      for (const b of bones) {
        expect(b.position.lengthSq()).toBeLessThan(4e6)
        expect(b.quaternion.length()).toBeCloseTo(1)
      }
    }
    expect(last).toBeGreaterThan(380)
    expect(last).toBeLessThan(crouched ? 530 : 650)
    expect(head.position.y).toBeLessThan(240)
    expect(wrist.position.distanceTo(before[heldJoints.weak])).toBeGreaterThan(200)
    expect(actor.down(id, 890)).toBe(false)
    expect(actor.root.visible).toBe(false)
    actor.pose(p, true, 920)
    expect(actor.root.visible).toBe(true)
    expect(head.position.y).toBeGreaterThan(1000)
    if (id) expect(actor.muzzle(id, new Vector3())).toBeDefined()
  }
  actor.dispose()
})

it('shares structural buffers and recolors enemy armor without changing neutral equipment', () => {
  const kit = operatorKit()
  for (const uniform of kit.uniforms) {
    for (const key of ['position', 'normal', 'skinIndex', 'skinWeight']) {
      const shared = uniform.ally[0].getAttribute(key)
      for (const g of [...uniform.ally, ...uniform.enemy]) expect(g.getAttribute(key)).toBe(shared)
    }
    uniform.setEnemy('#e14b52')
    const colors = uniform.enemy[0].getAttribute('color')
    const original = Float32Array.from(colors.array)
    uniform.setEnemy('#ffd400')
    const yellow = new Color('#ffd400')
    let changed = 0, neutral = 0
    for (let i = 0; i < colors.count; i++) {
      if (original[i * 3] !== colors.getX(i)) {
        changed++
        expect(colors.getZ(i)).toBe(yellow.b)
      } else neutral++
    }
    expect(changed).toBeGreaterThan(100)
    expect(neutral).toBeGreaterThan(changed)
  }
})

it('keeps each third-person flash on the moving barrel through a turn, recoil and a reload', () => {
  const actor = new Operator(operatorKit())
  const gun = actor.root.children[1] as SkinnedMesh
  const bones = gun.skeleton.bones
  const p = player(0)
  const out = new Vector3()
  expect(actor.muzzle(1, out)).toBeUndefined()
  for (let id = 1; id <= 4; id++) {
    actor.reset()
    p.weaponId = id
    for (let frame = 0; frame < 50; frame++) {
      p.position = [2 + frame * 0.026, 0, -3]
      p.flags = layout.playerFlags.alive | layout.playerFlags.grounded |
        (frame > 18 ? layout.playerFlags.reloading : 0)
      p.yaw = (frame * 1200 + 60000) & 65535
      p.pitch = Math.round(8000 * Math.sin(frame / 10))
      if (frame === 8) p.shotSeq++
      actor.pose(p, false, frame * 16)
      const expected = bones[heldJoints.grip].localToWorld(new Vector3(0, 12, -reach[id]))
      expect(actor.muzzle(id, out)!.distanceTo(expected)).toBeLessThan(1e-8)
      expect(actor.muzzle(id % 4 + 1, out)).toBeUndefined()
    }
  }
  actor.dispose()
})

it('cycles the third-person Longbow bolt under the firing hand and returns it to the grip', () => {
  const actor = new Operator(operatorKit())
  const p = { ...player(1), weaponId: 4 }
  const bones = (actor.root.children[1] as SkinnedMesh).skeleton.bones
  const slide = bones[heldJoints.slide], strong = bones[heldJoints.strong]
  actor.pose(p, true, 0)
  p.shotSeq++
  for (let age = 0; age <= bolt.ready; age += 5) {
    actor.pose(p, true, 30 + age)
    if (age >= bolt.grip && age <= bolt.lock) {
      const palm = new Vector3(0, -41, -15).applyQuaternion(strong.quaternion).add(strong.position)
      const knob = new Vector3(76, -23, 38).applyQuaternion(slide.quaternion).add(slide.position)
      expect(knob.distanceTo(palm)).toBeLessThan(1e-6)
    }
    if (age === 600) expect(slide.position.z).toBe(78)
  }
  expect(strong.position.length()).toBe(0)
  expect(strong.quaternion.w).toBe(1)
  expect(slide.position.length()).toBe(0)
  actor.dispose()
})

it('seats the replacement magazine, charges a known empty gun and clears the working hand on switch', () => {
  const actor = new Operator(operatorKit())
  const bones = (actor.root.children[1] as SkinnedMesh).skeleton.bones
  const { magazine: mag, weak, lever, slide } = heldJoints
  for (const id of [1, 2, 3]) {
    actor.reset()
    const p = { ...player(0), weaponId: id }
    const duration = params.weapons[id].reloadSec * 1000
    actor.pose(p, false, 0)
    p.shotSeq = params.weapons[id].magazine
    actor.pose(p, false, 100)
    p.flags |= layout.playerFlags.reloading
    const pose = (t: number) => actor.pose(p, false, 200 + t * duration)
    for (let n = 0; n <= 30; n++) pose(n / 100)
    expect(bones[mag].position.y).toBeLessThan(-130)
    for (let n = 31; n <= 78; n++) pose(n / 100)
    pose(magazine.pull)
    expect(bones[mag].position.length()).toBe(0)
    expect(bones[slide].position.z).toBeGreaterThan(30)
    if (id !== 1) expect(bones[lever].position.z).toBeGreaterThan(40)
    const palm = new Vector3(-32, -48, -support[id]).applyQuaternion(bones[weak].quaternion).add(bones[weak].position)
    const control = id === 1 ? new Vector3(-35, 17, 6 + bones[slide].position.z)
      : new Vector3(-75, 17, (id === 2 ? -177 : -183) + bones[lever].position.z)
    expect(control.distanceTo(palm)).toBeLessThan(1e-6)
    p.weaponId = 0
    p.flags &= ~layout.playerFlags.reloading
    pose(0.8)
    for (const index of [mag, lever, slide]) expect(bones[index].position.length()).toBe(0)
    expect(bones[weak].quaternion.w).toBe(1)
    p.weaponId = id
    pose(0.85)
    expect(bones[weak].position.length()).toBeLessThan(1e-6)
  }
  actor.dispose()
})

it('cycles the detailed armory parts on the same sockets as a match, with no old model left behind', () => {
  const kit = operatorKit()
  const actor = new Operator(kit)
  const viewer = new ViewModel(new Scene(), kit.material)
  const bones = (actor.root.children[0] as SkinnedMesh).skeleton.bones
  for (const weapon of [3, 2, 1, 4, 0, 3]) {
    actor.reset()
    actor.displayWeapon(weapon, viewer)
    const mounts = [heldJoints.grip, heldJoints.magazine, heldJoints.slide, heldJoints.lever]
    for (const index of mounts) {
      const children = bones[index].children.filter(part => part instanceof Mesh)
      const present = index === heldJoints.grip || weapon > 0 &&
        (index !== heldJoints.lever || weapon === 2 || weapon === 3)
      expect(children).toHaveLength(present ? 1 : 0)
    }
    expect(actor.root.children).toHaveLength(3)
    if (!weapon) continue
    const reload = params.weapons[weapon].reloadSec * 1000
    let travel = 0, pull = 0, opened = 0
    for (let elapsed = 0; elapsed < reload + 540; elapsed += 10) {
      const pose = studioPose({ motion: 'reload', slot: 1, weapon, elapsed })
      actor.pose(pose, true, elapsed)
      travel = Math.max(travel, -bones[heldJoints.magazine].position.y)
      if (elapsed >= 360) opened = Math.max(opened, bones[heldJoints.slide].position.z)
      pull = Math.max(pull, bones[heldJoints.lever].position.z)
    }
    expect(travel).toBeGreaterThan(145)
    expect(opened).toBeGreaterThan(30)
    expect(pull > 40).toBe(weapon === 2 || weapon === 3)
    for (const index of mounts.slice(1)) expect(bones[index].position.lengthSq()).toBe(0)
  }
  actor.dispose()
})

it('drives the motion exhibit with live movement and shot intervals', () => {
  for (const [weapon, config] of params.weapons.entries()) {
    const pose = (motion: Motion, elapsed: number) => studioPose({ slot: 4, motion, weapon, elapsed })
    expect(pose('walk', 1000).position[2]).toBeCloseTo(-config.moveSpeed * params.move.walkMult)
    expect(pose('run', 1000).position[2]).toBeCloseTo(-config.moveSpeed)
    expect(pose('strafe', 610).position[0]).toBeGreaterThan(1)
    expect(pose('strafe', 1930).position[0]).toBeLessThan(-1)
    expect(pose('crouch', 1250).flags & layout.playerFlags.crouched).toBeTruthy()
    expect(pose('fire', 239).shotSeq).toBe(0)
    expect(pose('fire', 240).shotSeq).toBe(1)
    const gap = config.fireIntervalTicks * 1000 / params.tickRate
    expect(pose('fire', 240 + gap - 0.1).shotSeq).toBe(1)
    if (config.automatic && weapon) expect(pose('fire', 240 + gap).shotSeq).toBe(2)
    expect(pose('reload', 360).emptyChamber).toBe(weapon > 0)
    expect(pose('reload', 360 + config.reloadSec * 1000).emptyChamber).toBe(false)
  }
})
