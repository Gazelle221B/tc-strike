import {
  BoxGeometry, CapsuleGeometry, Group, Mesh, MeshStandardMaterial, SphereGeometry, Vector3,
} from 'three/webgpu'
import type { Scene } from 'three/webgpu'
import { layout } from '../game/layout'
import type { Aim } from '../game/session'
import type { GameView } from '../game/layout'
import type { Settings } from '../game/settings'
import { params } from '../game/sim'
import { decodeAngles } from '../game/input'

const flags = layout.playerFlags
const box = new BoxGeometry()
const roles = [false, true] as const
const crouchShapes = roles.map((crouched) => {
  const { bodyRadius, bodyTopOffset, headOffset } = params.combat
  const height = crouched ? params.move.crouchHeight : params.move.height
  const bodyLength = height - bodyTopOffset - bodyRadius
  return {
    headY: height - headOffset, bodyY: bodyRadius + bodyLength / 2,
    body: new CapsuleGeometry(bodyRadius, bodyLength, 6, 12),
  }
})
const head = new SphereGeometry(params.combat.headRadius, 16, 12)
const visor = new SphereGeometry(1, 12, 8)

function part(parent: Group, material: MeshStandardMaterial, x: number, y: number, z: number,
  w: number, h: number, d: number) {
  const mesh = new Mesh(box, material)
  mesh.position.set(x, y, z)
  mesh.scale.set(w, h, d)
  parent.add(mesh)
  return mesh
}

export class Actors {
  private readonly models: Group[][]
  private readonly ally = new MeshStandardMaterial({ color: '#2dd4bf', emissive: '#2dd4bf', emissiveIntensity: 0.35, fog: false })
  private readonly enemy: MeshStandardMaterial
  private readonly bomb = new Group()
  private readonly led = new MeshStandardMaterial({ color: '#356453', emissive: '#8dfacf', emissiveIntensity: 0.2 })
  private readonly gun = new MeshStandardMaterial({ color: '#232a34', metalness: 0.2, roughness: 0.65, fog: false })

  constructor(scene: Scene, settings: Settings) {
    const color = settings.enemyColor === 'yellow' ? '#ffd400' : '#e14b52'
    this.enemy = new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, fog: false })
    const caseMaterial = new MeshStandardMaterial({ color: '#282e36', roughness: 0.83 })
    const straps = new MeshStandardMaterial({ color: '#777a7d', roughness: 0.76 })
    part(this.bomb, caseMaterial, 0, 0.09, 0, 0.32, 0.18, 0.24)
    for (const x of [-0.09, 0.09]) part(this.bomb, straps, x, 0.17, 0, 0.05, 0.045, 0.25)
    part(this.bomb, this.led, 0.02, 0.19, -0.06, 0.065, 0.02, 0.04)
    this.bomb.visible = false
    scene.add(this.bomb)
    this.models = Array.from({ length: layout.maxSlots }, () => Array.from({ length: 4 }, (_, index) => {
      const def = (index & 2) !== 0
      const shape = crouchShapes[index & 1]
      const model = new Group()
      const body = new Mesh(shape.body, this.ally)
      body.position.y = shape.bodyY
      const helmet = new Mesh(head, this.ally)
      helmet.position.y = shape.headY
      model.add(body, helmet)
      if (def) {
        const mask = new Mesh(visor, this.gun)
        mask.position.set(0, shape.headY, -0.125)
        mask.scale.set(0.125, 0.065, 0.065)
        model.add(mask)
      } else {
        for (const x of [-0.17, 0.17]) {
          const shoulder = part(model, this.ally, x, shape.headY - 0.32, 0, 0.18, 0.16, 0.27)
          shoulder.rotation.z = Math.sign(x) * -0.2
        }
      }
      part(model, this.gun, 0.15, shape.headY - 0.37, -0.235, 0.09, 0.1, 0.37)
      model.traverse((object) => { object.castShadow = true })
      model.visible = false
      scene.add(model)
      return model
    }))
  }

  update(view: GameView, cameraSlot: number, settings: Settings, pulse: boolean) {
    const color = settings.enemyColor === 'yellow' ? '#ffd400' : '#e14b52'
    this.enemy.color.set(color)
    this.enemy.emissive.set(color)
    const { bombState, bombPosition } = view.header
    this.bomb.visible = bombState === layout.bombState.dropped || bombState === layout.bombState.planted
    if (this.bomb.visible) this.bomb.position.set(...bombPosition)
    this.led.emissiveIntensity = pulse && bombState === layout.bombState.planted ? 2.8 : 0.18
    const local = view.players.find((p) => p.slot === view.header.localSlot)
    for (const variants of this.models) for (const model of variants) model.visible = false
    for (const player of view.players) {
      if (player.slot === cameraSlot || !(player.flags & flags.alive)) continue
      const isDef = Boolean(player.flags & flags.def)
      const model = this.models[player.slot][Number(isDef) * 2 + Number(Boolean(player.flags & flags.crouched))]
      const friendly = local && Boolean(local.flags & flags.def) === isDef
      const material = friendly ? this.ally : this.enemy
      for (const child of model.children) {
        if (child instanceof Mesh && child.material !== this.gun) child.material = material
      }
      model.visible = true
      model.position.set(...player.position)
      model.rotation.y = decodeAngles(player.yaw, player.pitch).yaw
    }
  }
}

const lengths = [0.32, 0.25, 0.46, 0.59, 0.72]
export class ViewModel {
  private readonly group = new Group()
  private readonly models: Group[]
  private readonly tip = new Vector3()
  private lastWeapon = -1
  private switchedAt = 0
  private lastFrame = 0
  private swayX = 0
  private swayY = 0

  constructor(scene: Scene) {
    const frame = new MeshStandardMaterial({ color: '#3c4858', metalness: 0.42, roughness: 0.58 })
    const grip = new MeshStandardMaterial({ color: '#28313d', roughness: 0.87 })
    const detail = new MeshStandardMaterial({ color: '#adb8c5', metalness: 0.55, roughness: 0.46 })
    this.models = lengths.map((length, id) => {
      const model = new Group()
      const blade = id === 0
      part(model, frame, 0, 0, -length * 0.3, 0.09, blade ? 0.04 : 0.075, length * 0.6)
      part(model, detail, 0, 0.009, -length * 0.78, blade ? 0.047 : 0.033, blade ? 0.025 : 0.035, length * 0.44)
      part(model, grip, 0, -0.059, 0.025, 0.08, 0.13, 0.09)
      part(model, detail, 0, 0.047, -length * 0.46, 0.025, 0.025, 0.04)
      if (id > 1) part(model, grip, 0, -0.058, -length * 0.31, 0.075, 0.11, 0.10)
      if (id === 4) part(model, detail, 0, 0.075, -length * 0.21, 0.065, 0.05, 0.18)
      model.visible = false
      this.group.add(model)
      return model
    })
    scene.add(this.group)
  }

  update(weapon: number, scoped: boolean, view: GameView, aim: Aim,
    now: number, shotAt: number, reduced: boolean) {
    if (weapon !== this.lastWeapon) {
      this.switchedAt = this.lastWeapon < 0 ? -Infinity : now
      this.lastWeapon = weapon
    }
    this.group.visible = !scoped && weapon >= 0
    for (const [id, model] of this.models.entries()) model.visible = id === weapon
    const switchDip = reduced ? 0 : Math.max(0, 1 - (now - this.switchedAt) / 250)
    const kick = reduced ? 0 : 0.03 * Math.max(0, 1 - (now - shotAt) / 80)
    const bob = reduced ? 0 : 0.004 * Math.sin(now / 70) *
      Math.min(1, Math.hypot(view.local.velocity[0], view.local.velocity[2]))
    const reloadTime = (params.weapons[weapon]?.reloadSec ?? 0) * params.tickRate
    const reload = reduced || view.local.reloadLeft === 0 || reloadTime === 0 ? 0 :
      Math.sin(Math.PI * Math.min(1, view.local.reloadLeft / reloadTime)) * 0.17
    const decay = Math.exp(-Math.max(0, now - this.lastFrame) / 65)
    this.lastFrame = now
    this.swayX = reduced ? 0 : this.swayX * decay + Math.max(-0.035, Math.min(0.035, aim.swayX * 0.0004))
    this.swayY = reduced ? 0 : this.swayY * decay + Math.max(-0.035, Math.min(0.035, aim.swayY * 0.0004))
    this.group.position.set(0.21 + this.swayX * 0.2, -0.2 + bob - switchDip * 0.18 - reload + this.swayY * 0.2, -0.38 + kick)
    this.group.rotation.set(-0.04 - switchDip * 0.25 - reload + this.swayY, this.swayX, reload * 2.4)
    this.group.updateMatrix()
  }

  muzzle(weapon: number) {
    return this.tip.set(0, 0.009, -(lengths[weapon] ?? 0.25)).applyMatrix4(this.group.matrix)
  }
}
