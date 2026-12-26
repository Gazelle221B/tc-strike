import { Color, Mesh, SkinnedMesh } from 'three/webgpu'
import { expect, it } from 'vitest'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { Operator, operatorKit } from '../render/operator'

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
    expect(skin.skeleton.bones).toHaveLength(13)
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
