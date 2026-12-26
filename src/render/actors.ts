import { DirectionalLight, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three/webgpu'
import type { Scene } from 'three/webgpu'
import { layout } from '../game/layout'
import type { Aim } from '../game/session'
import type { GameView } from '../game/layout'
import { enemyHex } from '../game/settings'
import type { Settings } from '../game/settings'
import { params } from '../game/sim'
import { Operator, operatorKit } from './operator'
import { Casings } from './cycle'
import { Carry } from './carry'
import { handleWeapon } from './handlingPose'
import { bolt, reloadDelay } from '../game/handling'
import { buildWeapon, reach, support } from './armory'
import { Forge, graphite, ink, ivory, orange, rubber, sides, silver, steel } from './armoryGeometry'

const flags = layout.playerFlags

function charge() {
  const g = new Forge(), lamp = new Forge()
  const root = new Group()
  g.plate(ink, 0, 79, 0, 392, 157, 254, 26, 0, 0, 18)
  g.plate(graphite, 0, 86, 0, 381, 154, 257, 25, 0, 0, 14)
  for (const s of sides) {
    g.plate(orange, s * 139, 88, 0, 65, 176, 267, 15, 0, 0, 9)
    g.plate(rubber, s * 139, 90, 0, 32, 180, 271, 9)
    g.plate(steel, s * 139, 181, -32, 47, 11, 56, 4)
    g.plate(ivory, s * 139, 101, -137, 21, 43, 5, 2)
    g.tube(ink, 93, s * 130, 60, 11, s * 59)
    g.tube(orange, 93, s * 136, 34, 8, s * 59)
    g.span(orange, [s * 68, 171, 35], [s * 93, 209, 52], 11)
    g.span(orange, [s * 93, 209, 52], [s * 147, 180, 72], 11)
  }
  g.plate(rubber, 0, 177, 0, 177, 47, 201, 10, 0, 0, 7)
  g.plate(ink, 0, 202, -51, 149, 7, 72, 3)
  for (let i = 0; i < 5; i++) lamp.plate(ivory, i * 24 - 48, 208, -51, 15, 5, 38, 2)
  for (let i = 0; i < 12; i++) g.plate(i === 11 ? orange : silver, i % 4 * 32 - 48, 204, 7 + Math.floor(i / 4) * 31, 24, 9, 22, 3)
  lamp.plate(ivory, 0, 101, 0, 43, 12, 263, 3)
  const led = new MeshStandardMaterial({ color: '#3d6566', emissive: '#5dffdb' })
  const housing = new Mesh(g.geometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.62 }))
  housing.castShadow = true
  root.add(housing, new Mesh(lamp.geometry(), led))
  root.scale.setScalar(0.001)
  root.visible = false
  return { root, led }
}

export class Actors {
  readonly kit = operatorKit()
  private readonly models = Array.from({ length: layout.maxSlots }, () => new Operator(this.kit))
  private readonly bomb = charge()
  private color = ''

  constructor(scene: Scene, settings: Settings, private readonly reduced = false) {
    this.palette(settings)
    scene.add(this.bomb.root, ...this.models.map(m => m.root))
  }

  private palette(settings: Settings) {
    const color = enemyHex(settings)
    if (this.color === color) return
    this.color = color
    for (const uniform of this.kit.uniforms) uniform.setEnemy(color)
  }

  dispose() {
    for (const actor of this.models) actor.dispose()
    for (const uniform of this.kit.uniforms) {
      for (const geometry of [...uniform.ally, ...uniform.enemy]) geometry.dispose()
    }
    for (const weapon of this.kit.weapons) weapon.dispose()
  }

  reset() {
    for (const actor of this.models) actor.reset()
  }

  muzzle(slot: number, weapon: number, out: Vector3) {
    return this.models[slot]?.muzzle(weapon, out)
  }

  update(view: GameView, cameraSlot: number, settings: Settings, pulse: boolean, now: number, broadcast = false, showcase = false) {
    this.palette(settings)
    const { bombState, bombPosition } = view.header
    this.bomb.root.visible = bombState === layout.bombState.dropped || bombState === layout.bombState.planted
    if (this.bomb.root.visible) this.bomb.root.position.set(...bombPosition)
    this.bomb.led.emissiveIntensity = pulse && bombState === layout.bombState.planted ? 2.8 : 0.31
    const local = view.players.find(p => p.slot === view.header.localSlot)
    let visible = 0
    for (const player of view.players) {
      if (player.slot === cameraSlot) continue
      const actor = this.models[player.slot]
      if (player.flags & flags.alive) {
        const friendly = broadcast ? !(player.flags & flags.def) : !!local && !((local.flags ^ player.flags) & flags.def)
        actor.pose(player, friendly, now, showcase, this.reduced)
      } else if (showcase || this.reduced || !actor.down(player.slot, now)) continue
      visible |= 1 << player.slot
    }
    for (let i = 0; i < this.models.length; i++) if (!(visible & (1 << i))) this.models[i].root.visible = false
  }
}

const clamp = (n: number) => Math.min(1, Math.max(0, n))
export class ViewModel {
  private readonly group = new Group()
  private readonly models: ReturnType<typeof buildWeapon>[]
  private readonly tip = new Vector3()
  private lastWeapon = -1
  private switchedAt = 0
  private lastFrame = 0
  private swayX = 0
  private swayY = 0
  private readonly cases: Casings
  private readonly carry = new Carry()
  private inspection = 0
  private lastSeq = -1
  private slashedAt = -Infinity
  private reloadAt = -Infinity

  constructor(scene: Scene, finish: ReturnType<typeof operatorKit>['material']) {
    this.models = reach.map((_, id) => {
      const assembly = buildWeapon(id, finish)
      assembly.model.visible = false
      this.group.add(assembly.model)
      return assembly
    })
    this.cases = new Casings(scene, finish)
    this.group.scale.setScalar(0.001)
    const key = new DirectionalLight('#fff2d9', 2.4)
    key.position.set(-3, 5, 2)
    const rim = new DirectionalLight('#b7eaff', 2.1)
    rim.position.set(2, 1, -4)
    scene.add(this.group, key, rim)
  }

  // The inspection rack reuses the live first-person meshes without moving the game rig.
  unheld(id: number) {
    const { model, slide, clip, lever } = this.models[id]
    const weapon = new Group()
    for (const part of [model.children[0], slide, clip, lever]) {
      if (!(part instanceof Mesh)) continue
      const copy = new Mesh(part.geometry, part.material)
      copy.name = part === slide ? 'action' : part === clip ? 'magazine' : part === lever ? 'lever' : 'frame'
      weapon.add(copy)
    }
    return weapon
  }

  reset() {
    if (this.models[this.lastWeapon]) this.models[this.lastWeapon].model.visible = false
    this.lastWeapon = this.lastSeq = -1
    this.switchedAt = this.slashedAt = this.reloadAt = -Infinity
    this.lastFrame = this.swayX = this.swayY = this.inspection = 0
    this.carry.reset()
    this.cases.reset()
  }

  update(weapon: number, scoped: boolean, view: GameView, aim: Aim,
    now: number, shotAt: number, reduced: boolean) {
    const current = this.models[weapon]
    const spectate = view.view.spectateSlot !== layout.none
    const player = view.players.find(p => p.slot === (spectate ? view.view.spectateSlot : view.header.localSlot))
    const seq = spectate ? player?.shotSeq : view.local.shotCounter
    if (weapon !== this.lastWeapon) {
      if (this.models[this.lastWeapon]) this.models[this.lastWeapon].model.visible = false
      this.switchedAt = this.lastWeapon < 0 ? -Infinity : now
      this.lastWeapon = weapon
      this.inspection = 0
      this.slashedAt = this.reloadAt = -Infinity
    } else if (weapon === 0 && seq !== this.lastSeq) this.slashedAt = now
    this.lastSeq = seq ?? -1
    this.group.visible = !scoped && !!current
    if (!current) { this.cases.reset(); this.carry.reset(); return }
    current.model.visible = true
    const blade = weapon === 0, pistol = weapon === 1
    const dip = reduced ? 0 : clamp(1 - (now - this.switchedAt) / (params.combat.switchSec * 1000)) ** 2
    const kick = reduced || blade || shotAt < this.switchedAt ? 0 : clamp(1 - (now - shotAt) / (weapon === 4 ? 235 : 103)) ** 2
    const slash = reduced ? 0 : Math.sin(clamp((now - this.slashedAt) / 410) * Math.PI) ** 2
    const dt = Math.max(0, Math.min(100, now - this.lastFrame))
    const carry = this.carry
    if (reduced || spectate || !player || now < this.lastFrame || now - this.lastFrame > 250) carry.reset()
    else carry.update(view.local.velocity, aim.yaw, !!(player.flags & flags.grounded), dt)
    const age = shotAt < this.switchedAt ? Infinity : now - shotAt
    const reloadMs = (params.weapons[weapon]?.reloadSec ?? 0) * 1000
    const empty = !spectate && (pistol ? view.local.magPistol === 0 : view.local.magPrimary === 0)
    // Only the local snapshot carries time remaining. Follow the remote reload flag in spectator views.
    const reloading = !!(player && player.flags & flags.reloading)
    if (!reloading) this.reloadAt = -Infinity
    else if (this.reloadAt === -Infinity) this.reloadAt = now
    const elapsed = !spectate && view.local.reloadLeft
      ? reloadMs - view.local.reloadLeft * 1000 / params.tickRate : reloading ? now - this.reloadAt : 0
    const delay = reloadDelay(weapon, empty, Math.max(0, age - elapsed))
    const cycle = reduced || !reloadMs ? 0 : clamp((elapsed - delay) / (reloadMs - delay))
    const decay = Math.exp(-dt / 65)
    this.lastFrame = now
    this.swayX = reduced ? 0 : Math.max(-0.055, Math.min(0.055, this.swayX * decay + aim.swayX * 0.00036))
    this.swayY = reduced ? 0 : Math.max(-0.045, Math.min(0.045, this.swayY * decay + aim.swayY * 0.00032))
    this.group.position.set((blade ? 0.191 : pistol ? 0.152 : 0.202) + this.swayX * 0.14 + carry.x
      - slash * 0.27, (blade ? -0.124 : pistol ? -0.119 : -0.179) + carry.y - dip * 0.22
      + this.swayY * 0.12 + kick * 0.008 + slash * 0.037,
      (blade ? -0.402 : pistol ? -0.433 : -0.425) + carry.z + kick * 0.046 - slash * 0.092)
    this.group.rotation.set((blade ? 0.205 : 0.042) + this.swayY - dip * 0.54 + kick * (pistol ? 0.18 : 0.077)
      - slash * 0.34, (blade ? 0.53 : pistol ? 0.201 : 0.162) + this.swayX + slash * 0.64,
      (blade ? -0.62 : -0.047) + carry.roll - dip * 0.38 - slash * 0.55)
    if (!blade) handleWeapon(current, this.group, weapon, age, empty, cycle, reduced)
    // Let the player roll the lit side of the model into view. Never delay a shot or scope.
    const cancel = spectate || scoped || reloading || age < (weapon === 4 ? bolt.ready : 180) || now - this.slashedAt < 410
    const look = aim.inspecting && !cancel && now - this.switchedAt > 200 ? 1 : 0
    this.inspection = cancel || reduced ? look : this.inspection + (look - this.inspection) * (1 - Math.exp(-dt / (look ? 105 : 45)))
    if (this.inspection > 0.002) {
      const a = this.inspection
      const turn = reduced ? 0 : Math.sin(now * 0.0017)
      const { position: p, rotation: r } = this.group
      p.x += ((blade ? 0.139 : pistol ? 0.117 : weapon === 2 ? 0.115 : 0.161) - p.x) * a
      p.y += ((blade ? -0.015 : pistol ? -0.018 : -0.041) - p.y) * a
      p.z += ((blade ? -0.35 : pistol ? -0.325 : weapon === 2 ? -0.462 : weapon === 3 ? -0.592 : -0.67) - p.z) * a
      r.set(r.x + (0.105 - r.x) * a, r.y + (1.23 + 0.09 * turn - r.y) * a,
        r.z + ((blade ? -0.16 : -0.25) + 0.15 * turn - r.z) * a)
    }
    if (blade) {
      // The balance hand stays in camera space during the cut, with its own recovery arc.
      current.weak.quaternion.copy(this.group.quaternion).invert()
      current.weak.position.set(-0.204 - slash * 0.075, -0.163 - dip * 0.21 + carry.y * 0.7 - slash * 0.067, -0.43)
        .sub(this.group.position).multiplyScalar(1000).applyQuaternion(current.weak.quaternion)
    }
    this.group.updateMatrix()
    this.cases.update(now, shotAt, weapon, this.group.matrix, reduced || scoped || blade || shotAt < this.switchedAt)
  }

  muzzle(weapon: number) {
    return this.tip.set(0, 12, -(reach[weapon] ?? 250)).applyMatrix4(this.group.matrix)
  }
}
