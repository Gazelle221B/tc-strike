import {
  Bone, Group, Mesh, Skeleton, SkinnedMesh, Sphere, Vector3,
} from 'three/webgpu'
import { decodeAngles } from '../game/input'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { params } from '../game/sim'
import { Forge, sides } from './armoryGeometry'
import { reach, support, worldWeapon } from './armory'
import { uniform } from './operatorSuit'
import { worldHands } from './armoryHands'
import { fieldFinish } from './finish'

const axis = new Vector3(), bend = new Vector3()
const flags = layout.playerFlags
const down = new Vector3(0, -1, 0)
const lower = new Vector3()
const shoulder = new Vector3(), elbow = new Vector3(), hand = new Vector3()
const hip = new Vector3(), knee = new Vector3(), ankle = new Vector3()

// All sockets start at identity. Each rigid part is built in its socket's own frame,
// so changing stance requires only bone transforms, including in the shadow pass.
const joints = { spine: 0, skull: 1, grip: 2, left: 3, right: 8 }
const boneCount = 13
function held(id: number) {
  const g = new Forge()
  worldWeapon(g, id)
  worldHands(g, id, support[id])
  return g.geometry()
}

export function operatorKit() {
  return {
    uniforms: [uniform(false), uniform(true)],
    weapons: reach.map((_, id) => held(id)),
    material: fieldFinish(),
  }
}
export type Kit = ReturnType<typeof operatorKit>

function segment(bone: Bone, a: Vector3, b: Vector3, length: number) {
  lower.subVectors(b, a)
  bone.position.copy(a)
  bone.scale.y = lower.length() / length
  bone.quaternion.setFromUnitVectors(down, lower.normalize())
}

export class Operator {
  readonly root = new Group()
  private readonly bones = Array.from({ length: boneCount }, () => new Bone())
  private readonly skin: SkinnedMesh
  private readonly weapon: Mesh
  private prop?: { item: Group; gloves: Mesh; id: number }
  private phase = 0
  private lastMove = 0
  private strafe = 0
  private forward = 1
  private gait = 0
  private sequence = -1
  private fired = -Infinity

  constructor(private readonly kit: Kit) {
    this.skin = new SkinnedMesh(kit.uniforms[0].ally[0], kit.material)
    this.skin.add(...this.bones)
    this.skin.bind(new Skeleton(this.bones))
    this.skin.boundingSphere = new Sphere(new Vector3(0, 890, 0), 1050)
    this.weapon = new Mesh(kit.weapons[0], kit.material)
    this.bones[joints.grip].add(this.weapon)
    this.skin.castShadow = this.weapon.castShadow = true
    this.skin.receiveShadow = this.weapon.receiveShadow = true
    this.root.add(this.skin)
    this.root.scale.setScalar(0.001)
    this.root.visible = false
  }

  // Only the studio borrows the full-resolution first-person assemblies. The live rig stays at two draws.
  displayWeapon(id: number, model: { unheld(id: number): Group }) {
    if (this.prop?.id === id) return
    if (this.prop) {
      this.bones[joints.grip].remove(this.prop.item)
      this.prop.gloves.geometry.dispose()
    }
    this.weapon.visible = false
    const g = new Forge()
    worldHands(g, id, support[id])
    const gloves = new Mesh(g.geometry(), this.kit.material)
    const item = model.unheld(id).add(gloves)
    this.bones[joints.grip].add(item)
    this.prop = { item, gloves, id }
  }

  dispose() {
    this.prop?.gloves.geometry.dispose()
    this.skin.skeleton.dispose()
  }

  reset() {
    this.root.visible = false
    this.phase = this.lastMove = this.strafe = this.gait = 0
    this.forward = 1
    this.fired = -Infinity
    this.sequence = -1
  }

  pose(p: Pick<GameView['players'][number], 'slot' | 'yaw' | 'pitch' | 'flags' | 'weaponId' | 'shotSeq' | 'position'>,
    friendly: boolean, now: number, showcase = false) {
    const { yaw, pitch } = decodeAngles(p.yaw, p.pitch)
    const def = Number(Boolean(p.flags & flags.def))
    const crouched = Boolean(p.flags & flags.crouched)
    const height = crouched ? params.move.crouchHeight : params.move.height
    const high = (height - params.combat.bodyTopOffset) * 1000
    const direction = Math.max(-1, Math.min(1, pitch))
    const dx = p.position[0] - this.root.position.x, dz = p.position[2] - this.root.position.z
    const distance = Math.hypot(dx, dz)
    if (this.root.visible && distance < 1) {
      this.phase += distance * 4.3
      if (distance > 0.001) {
        this.gait = Math.min(1, this.gait + distance * 5)
        this.strafe = (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / distance
        this.forward = -(dx * Math.sin(yaw) + dz * Math.cos(yaw)) / distance
        this.lastMove = now
      }
    } else this.gait = 0
    const strideWeight = this.gait * Math.max(0, 1 - Math.max(0, now - this.lastMove - 60) / 130)
    if (strideWeight === 0) this.gait = 0
    if (this.root.visible && p.shotSeq !== this.sequence) this.fired = now
    this.sequence = p.shotSeq
    this.root.visible = true
    this.root.position.set(...p.position)
    this.root.rotation.y = yaw
    const role = p.slot % 3
    this.skin.geometry = (friendly ? this.kit.uniforms[def].ally : this.kit.uniforms[def].enemy)[role]
    const id = this.kit.weapons[p.weaponId] ? p.weaponId : 1
    this.weapon.geometry = this.kit.weapons[id]
    const [spine, skull, grip] = this.bones
    const recoil = Math.max(0, 1 - (now - this.fired) / (id ? 122 : 310))
    const strike = id ? 0 : Math.sin(recoil * Math.PI)
    const reload = Boolean(p.flags & flags.reloading)
    const breath = (showcase ? 0 : Math.sin(now * 0.00285 + p.slot * 1.43) * (1 - strideWeight))
    const step = strideWeight * Math.sin(this.phase)
    const lean = crouched ? 0.21 : 0.11 + strideWeight * 0.07
    const dip = 22 * step * step
    const lift = high - dip + breath * 3
    // Blade the stance so the butt meets the forward edge of the firing shoulder.
    // Head and shoulders move only inside the existing simulation hit envelope.
    spine.position.set(-step * 10, lift + (showcase ? 7 : 0), -8)
    spine.scale.x = params.combat.bodyRadius / 0.26
    spine.rotation.set(-lean + direction * 0.18, -0.29 + step * 0.049 + (showcase ? role * 0.07 : 0),
      step * 0.031 - (crouched ? 0.05 : 0.014), 'YXZ')
    skull.position.set(11 - step * 7, (height - params.combat.headOffset) * 1000 - dip * 0.49 + breath * 1.4,
      -22 - (crouched ? 8 : 0))
    skull.scale.setScalar(params.combat.headRadius / 0.16)
    skull.rotation.set(direction * 0.78 - 0.076 - recoil * 0.039, showcase ? 0.11 * (role - 1) : 0, -0.056)
    const sidearm = id === 1, knife = id === 0
    const aimDrop = reload ? 153 : sidearm ? 17 : knife ? 165 : 1
    const length = sidearm ? 492 : knife ? 363 : 268
    if (showcase) {
      const lower = sidearm || knife
      grip.rotation.set(lower ? -0.71 : -0.43 - role * 0.072, lower ? 0.39 : 0.78 - role * 0.09,
        (role - 1) * 0.081 - 0.055, 'YXZ')
      grip.position.set(lower ? 42 : 71, lift - (lower ? 218 : 142) - role * 17, lower ? -367 : -269)
    } else {
      grip.rotation.set(direction * 0.89 + (reload ? 0.59 : 0) + recoil * (sidearm ? 0.21 : 0.09) - strideWeight * 0.09,
        knife ? 0.26 + strike * 0.91 : 0.079 - step * 0.017, reload ? 0.8 : -0.061 + step * 0.027, 'YXZ')
      grip.position.set((sidearm ? 32 : 88) - step * 7, lift - aimDrop + direction * length * 0.87 + 9 * recoil,
        -length * Math.cos(direction * 0.73) + recoil * 28 - strike * 194)
    }
    for (const s of sides) {
      const i = s < 0 ? joints.left : joints.right
      shoulder.set(s * 194, -25, 0).applyQuaternion(spine.quaternion).add(spine.position)
      hand.set(s * (knife && s < 0 ? 180 : 34), -53, (s < 0 ? -support[id] : 0) + 27)
        .applyQuaternion(grip.quaternion).add(grip.position)
      // Two-link elbow IK. Project a downward/outward pole onto the bend plane.
      axis.subVectors(hand, shoulder)
      const distance = Math.max(1, axis.length())
      axis.multiplyScalar(1 / distance)
      bend.set(s * (s < 0 ? 0.57 : 0.71), -1, 0.37)
      bend.addScaledVector(axis, -axis.dot(bend)).normalize()
      const a = Math.min(distance * 0.72, distance / 2 + (304 ** 2 - 284 ** 2) / (2 * distance))
      elbow.copy(shoulder).addScaledVector(axis, a).addScaledVector(bend, Math.sqrt(Math.max(1225, 304 ** 2 - a ** 2)))
      segment(this.bones[i], shoulder, elbow, 299)
      segment(this.bones[i + 1], elbow, hand, 300)

      const stride = s * step, foot = strideWeight * Math.max(0, s * Math.cos(this.phase))
      const airborne = !showcase && !(p.flags & flags.grounded) && p.position[1] > 0.05
      hip.set(s * 88, -467, 6).applyQuaternion(spine.quaternion).add(spine.position)
      ankle.set(s * (crouched ? 180 : 155) + stride * this.strafe * 154,
        81 + foot * 87 + (airborne ? s < 0 ? 94 : 193 : 0),
        s * (showcase ? 124 + 15 * role : 99 - 61 * strideWeight) - stride * this.forward * (crouched ? 117 : 243))
      knee.lerpVectors(hip, ankle, 0.51)
      knee.x += s * (crouched ? 78 : 25) + this.strafe * foot * 29
      knee.z -= (crouched ? 290 : 94) + foot * 85 + (airborne ? 70 : 0)
      knee.y += (crouched ? 134 : 0) + foot * 41
      segment(this.bones[i + 2], hip, knee, 425)
      segment(this.bones[i + 3], knee, ankle, 419)
      this.bones[i + 4].position.copy(ankle)
      this.bones[i + 4].rotation.set(-foot * 0.31 - (airborne ? 0.32 : 0), s > 0 ? -0.33 : 0.12, foot * 0.05)
    }
  }
}
