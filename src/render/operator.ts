import {
  Bone, Group, Quaternion, Skeleton, SkinnedMesh, Sphere, Vector3,
} from 'three/webgpu'
import type { Object3D } from 'three/webgpu'
import { decodeAngles } from '../game/input'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { params } from '../game/sim'
import { Forge, sides } from './armoryGeometry'
import { boltCycle, magazine, rackPull, ramp, reloadDelay } from '../game/handling'
import { heldJoints, reach, support, worldWeapon } from './armory'
import { cycleAction } from './cycle'
import { uniform } from './operatorSuit'
import { worldHands } from './armoryHands'
import { fieldFinish } from './finish'
import { Footwork } from './locomotion'
import { Fall } from './fall'

const axis = new Vector3(), bend = new Vector3()
const flags = layout.playerFlags
const down = new Vector3(0, -1, 0)
const inverse = new Quaternion()
const lower = new Vector3()
const shoulder = new Vector3(), elbow = new Vector3(), hand = new Vector3()
const hip = new Vector3(), knee = new Vector3(), ankle = new Vector3()

// All sockets start at identity. Each rigid part is built in its socket's own frame,
// so changing stance requires only bone transforms, including in the shadow pass.
const joints = { spine: 0, skull: 1, left: 3, right: 8, ...heldJoints }
const boneCount = joints.lever + 1
function held(id: number) {
  const g = new Forge()
  worldWeapon(g, id)
  worldHands(g, id, support[id], joints)
  return g.geometry(true)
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
  private readonly weapon: SkinnedMesh
  // Remote replicas expose shot sequence and reload state, never the opponent's private ammo counters.
  private readonly observed = new Uint8Array(reach.length)
  private prop?: { parts: Object3D[]; gloves: SkinnedMesh; id: number }
  private readonly motion = new Footwork()
  private lastPose = -Infinity
  private reloadAt = -Infinity
  private reloadWeight = 0
  private reloading = false
  private lastWeapon = -1
  private stance = 0
  private turnLag = 0
  private switched = -Infinity
  private sequence = -1
  private fired = -Infinity
  private fall?: Fall
  private hp = 0
  private hurt = -Infinity

  constructor(private readonly kit: Kit) {
    this.skin = new SkinnedMesh(kit.uniforms[0].ally[0], kit.material)
    this.skin.add(...this.bones.slice(0, joints.slide))
    this.bones[joints.grip].add(...this.bones.slice(joints.slide))
    this.skin.bind(new Skeleton(this.bones))
    this.skin.boundingSphere = new Sphere(new Vector3(0, 890, 0), 1050)
    this.weapon = new SkinnedMesh(kit.weapons[0], kit.material)
    this.weapon.bind(this.skin.skeleton)
    this.weapon.boundingSphere = new Sphere(new Vector3(0, 1130, -400), 1260)
    this.skin.castShadow = this.weapon.castShadow = true
    this.skin.receiveShadow = this.weapon.receiveShadow = true
    this.root.add(this.skin, this.weapon)
    this.root.scale.setScalar(0.001)
    this.root.visible = false
  }

  // Only the studio borrows the full-resolution first-person assemblies. The live rig stays at two draws.
  displayWeapon(id: number, model: { unheld(id: number): Group }) {
    if (this.prop?.id === id) return
    if (this.prop) {
      for (const part of this.prop.parts) part.removeFromParent()
      this.prop.gloves.removeFromParent()
      this.prop.gloves.geometry.dispose()
    }
    this.weapon.visible = false
    const g = new Forge()
    worldHands(g, id, support[id], joints)
    const gloves = new SkinnedMesh(g.geometry(true), this.kit.material)
    gloves.bind(this.skin.skeleton, this.skin.bindMatrix)
    gloves.frustumCulled = false
    this.root.add(gloves)
    const parts = model.unheld(id).children.slice()
    for (const part of parts) {
      const socket = part.name === 'action' ? joints.slide : part.name === 'magazine' ? joints.magazine
        : part.name === 'lever' ? joints.lever : joints.grip
      this.bones[socket].add(part)
    }
    this.prop = { parts, gloves, id }
  }

  /** Studio ground contact in the root's local frame, in metres. */
  sole(right: boolean, out: Vector3) {
    const boot = this.bones[(right ? joints.right : joints.left) + 4]
    out.set(0, -81, -49).applyQuaternion(boot.quaternion).add(boot.position).multiplyScalar(0.001)
    return boot.rotation.y
  }

  /** Actual barrel location after shoulder, stance, recoil and reload transforms. */
  muzzle(id: number, out: Vector3) {
    if (!this.root.visible || this.fall || id !== this.lastWeapon || !reach[id]) return
    const grip = this.bones[joints.grip]
    return out.set(0, 12, -reach[id]).applyQuaternion(grip.quaternion).add(grip.position)
      .multiply(this.root.scale).applyQuaternion(this.root.quaternion).add(this.root.position)
  }

  dispose() {
    this.prop?.gloves.geometry.dispose()
    this.skin.skeleton.dispose()
  }

  reset() {
    this.root.visible = false
    this.motion.reset()
    this.fall = undefined
    this.hurt = -Infinity
    this.hp = 0
    this.observed.fill(0)
    this.lastPose = this.reloadAt = -Infinity
    this.reloadWeight = 0
    this.reloading = false
    this.lastWeapon = -1
    this.stance = this.turnLag = 0
    this.fired = this.switched = -Infinity
    this.sequence = -1
  }

  pose(p: Pick<GameView['players'][number], 'slot' | 'yaw' | 'pitch' | 'flags' | 'weaponId' | 'shotSeq' | 'position'> & { hp?: number; emptyChamber?: boolean },
    friendly: boolean, now: number, showcase = false, reduced = false) {
    const { yaw, pitch } = decodeAngles(p.yaw, p.pitch)
    const def = Number(Boolean(p.flags & flags.def))
    const crouched = Boolean(p.flags & flags.crouched)
    const direction = Math.max(-1, Math.min(1, pitch))
    const dt = Math.max(0, Math.min(100, now - this.lastPose))
    const discontinuity = !!this.fall || !this.root.visible || now <= this.lastPose || now - this.lastPose > 300 ||
      Math.hypot(p.position[0] - this.root.position.x, p.position[1] - this.root.position.y, p.position[2] - this.root.position.z) > 1.2
    if (discontinuity) this.motion.reset()
    this.fall = undefined
    if (discontinuity || showcase || reduced) this.hurt = -Infinity
    else if (p.hp !== undefined && p.hp < this.hp) this.hurt = now
    this.hp = p.hp ?? 0
    const flinch = ramp(now - this.hurt, 0, 45) - ramp(now - this.hurt, 45, 188)
    // Remote snapshots signal the start of a crouch and the end of standing up.
    // Match the simulation's descent and recover quickly once the flag clears.
    const transition = params.move.crouchTicks * 1000 / params.tickRate
    this.stance = discontinuity ? Number(crouched) : crouched ? Math.min(1, this.stance + dt / transition)
      : Math.max(0, this.stance - dt / 62)
    const height = params.move.height + (params.move.crouchHeight - params.move.height) * this.stance
    const high = (height - params.combat.bodyTopOffset) * 1000
    const delta = this.root.rotation.y - yaw
    this.turnLag = discontinuity || showcase ? 0 : Math.max(-0.23, Math.min(0.23,
      this.turnLag * Math.exp(-dt / 87) + Math.atan2(Math.sin(delta), Math.cos(delta)) * 0.42))
    const grounded = showcase || !!(p.flags & flags.grounded) || p.position[1] <= 0.05
    this.motion.update(p.position, yaw, now, grounded, this.stance, showcase)
    const strideWeight = showcase ? 0 : this.motion.weight
    if (discontinuity) this.observed.fill(0)
    if (discontinuity || p.weaponId !== this.lastWeapon) {
      this.fired = -Infinity
      this.switched = discontinuity ? -Infinity : now
      this.reloadWeight = 0
    }
    if (this.reloading && !(p.flags & flags.reloading) && this.lastWeapon === p.weaponId) this.observed[p.weaponId] = 0
    if (!discontinuity && p.shotSeq !== this.sequence && p.weaponId === this.lastWeapon) {
      this.fired = now
      this.observed[p.weaponId] += (p.shotSeq - this.sequence) & 255
    }
    this.lastPose = now
    this.sequence = p.shotSeq
    this.root.visible = true
    this.root.position.set(...p.position)
    this.root.rotation.y = yaw
    const role = p.slot % 3
    this.skin.geometry = (friendly ? this.kit.uniforms[def].ally : this.kit.uniforms[def].enemy)[role]
    const id = this.kit.weapons[p.weaponId] ? p.weaponId : 1
    this.weapon.geometry = this.kit.weapons[id]
    const [spine, skull, grip] = this.bones
    const shotAge = now - this.fired
    const recoil = Math.max(0, 1 - shotAge / (id ? 122 : 310)) ** 2
    const strike = id ? 0 : Math.sin(recoil * Math.PI)
    const reload = Boolean(p.flags & flags.reloading)
    if (reload && (!this.reloading || id !== this.lastWeapon)) this.reloadAt = now
    if (discontinuity) this.reloadAt = reload ? now : -Infinity
    const empty = p.emptyChamber ?? (id !== 0 && this.observed[id] >= params.weapons[id].magazine)
    const delay = reload ? reloadDelay(id, empty, Math.max(0, this.reloadAt - this.fired)) : 0
    const duration = (params.weapons[id]?.reloadSec || 1) * 1000 - delay
    const reloadProgress = reload ? Math.max(0, Math.min(1, (now - this.reloadAt - delay) / duration)) : 0
    const handling = ramp(reloadProgress, 0, 0.165) - ramp(reloadProgress, 0.81, 1)
    this.reloadWeight += (handling - this.reloadWeight) * (1 - Math.exp(-dt / 43))
    if (discontinuity || showcase) this.reloadWeight = 0
    this.reloading = reload
    this.lastWeapon = id
    const breath = (showcase ? 0 : Math.sin(now * 0.00285 + p.slot * 1.43) * (1 - strideWeight))
    const step = strideWeight * Math.sin(this.motion.phase)
    const lean = (0.105 + this.stance * 0.105) - flinch * 0.085 + strideWeight * this.motion.forward * 0.052
    const dip = 15 * step * step + this.motion.landing * 28
    const sideLean = this.motion.strafe * strideWeight * 0.04
    const lift = high - dip + breath * 3
    // Blade the stance so the butt meets the forward edge of the firing shoulder.
    // Head and shoulders move only inside the existing simulation hit envelope.
    spine.position.set(-step * 7 - sideLean * 70, lift + (showcase ? 7 : 0), -8)
    spine.scale.x = params.combat.bodyRadius / 0.26
    spine.rotation.set(-lean + direction * 0.18, -0.29 + this.turnLag + step * 0.036 + this.reloadWeight * 0.11 + (showcase ? role * 0.07 : 0),
      step * 0.021 - sideLean - 0.014 - this.stance * 0.036, 'YXZ')
    skull.position.set(11 - step * 7, (height - params.combat.headOffset) * 1000 - dip * 0.49 + breath * 1.4,
      -22 - this.stance * 8)
    skull.scale.setScalar(params.combat.headRadius / 0.16)
    skull.rotation.set(direction * 0.78 - 0.076 - recoil * 0.039 + flinch * 0.11 - this.reloadWeight * 0.16,
      showcase ? 0.11 * (role - 1) : this.reloadWeight * 0.08, -0.056 + step * 0.014)
    const sidearm = id === 1, knife = id === 0
    const turn = id === 4 ? boltCycle(shotAge, empty, reloadProgress) : undefined
    const switchDip = (1 - ramp(now - this.switched, 0, params.combat.switchSec * 1000)) ** 2
    const aimDrop = switchDip * 169 + this.reloadWeight * 142 + (turn?.roll ?? 0) * 58 + (sidearm ? 17 : knife ? 165 : 1)
    const length = sidearm ? 492 : knife ? 363 : 268
    if (showcase) {
      const lower = sidearm || knife
      grip.rotation.set(lower ? -0.71 : -0.43 - role * 0.072, lower ? 0.39 : 0.78 - role * 0.09,
        (role - 1) * 0.081 - 0.055, 'YXZ')
      grip.position.set(lower ? 42 : 71, lift - (lower ? 218 : 142) - role * 17, lower ? -367 : -269)
    } else {
      grip.rotation.set(direction * 0.89 - switchDip * 0.48 + this.reloadWeight * 0.29 + recoil * (sidearm ? 0.21 : 0.09) - strideWeight * 0.055,
        knife ? 0.26 + strike * 0.91 : 0.079 - step * 0.017 + this.reloadWeight * 0.19,
        -0.061 - this.reloadWeight * 0.47 + (turn?.roll ?? 0) * 0.23 + step * 0.018, 'YXZ')
      grip.position.set((sidearm ? 32 : 88) - step * 7, lift - aimDrop + direction * length * 0.87 + 9 * recoil,
        -length * Math.cos(direction * 0.73) + recoil * 28 - strike * 194 + flinch * 17)
    }
    const slide = this.bones[joints.slide], mag = this.bones[joints.magazine]
    const weak = this.bones[joints.weak], strong = this.bones[joints.strong], lever = this.bones[joints.lever]
    const t = reloadProgress
    cycleAction(slide, id, shotAge, empty, t, false)
    const seat = empty ? magazine.dryIn : magazine.in
    const take = ramp(t, magazine.out, 0.33) - ramp(t, seat - 0.21, seat)
    const belt = ramp(t, 0.2, 0.35) - ramp(t, seat - 0.19, seat - 0.07)
    mag.position.set(-95 * belt, -185 * take, (sidearm ? 39 : -15) * take + 93 * belt)
    mag.rotation.z = -0.24 * belt
    lever.position.z = empty && (id === 2 || id === 3) ? rackPull(t) * (id === 2 ? 44 : 46) : 0

    // Carry the support glove with the magazine and then bring it up to the charging control.
    const rack = empty && id < 4
    const grasp = ramp(t, 0, magazine.out) - (rack ? ramp(t, magazine.pull, magazine.grip)
      : ramp(t, seat + 0.03, seat + 0.23))
    const catchUp = rack ? ramp(t, seat, magazine.catch) : 0
    hand.set(-32, sidearm ? -148 : id === 4 ? -89 : -124, sidearm ? 34 : -136)
      .applyQuaternion(mag.quaternion).add(mag.position)
    if (catchUp) {
      axis.set(sidearm ? -35 : -75, 17, sidearm ? 6 + slide.position.z : (id === 2 ? -177 : -183) + lever.position.z)
      hand.lerp(axis, catchUp)
    }
    weak.rotation.set(0.14 * grasp, -0.19 * grasp, (mag.rotation.z + catchUp * 0.41) * grasp)
    axis.set(knife ? -180 : -32, -48, -support[id])
    weak.position.lerpVectors(axis, hand, grasp).sub(axis.applyQuaternion(weak.quaternion))
    weak.position.x -= Math.sin(grasp * Math.PI) * 44
    if (knife && !showcase) {
      // The free hand guards the chest while the blade arm extends.
      weak.position.set(-182, lift - 164 - 53 * strike, -333 + 75 * strike)
        .sub(grip.position).applyQuaternion(inverse.copy(grip.quaternion).invert()).sub(axis)
    }
    strong.position.setScalar(0)
    strong.quaternion.identity()
    if (turn?.hand) {
      strong.rotation.set(0.18 * turn.hand, 0.36 * turn.hand, -0.32 * turn.hand)
      hand.set(76, -23, 38).applyQuaternion(slide.quaternion).add(slide.position)
      axis.set(0, -41, -15)
      strong.position.lerpVectors(axis, hand, turn.hand).sub(axis.applyQuaternion(strong.quaternion))
      strong.position.x += 35 * Math.sin(Math.PI * turn.hand)
    }
    for (const s of sides) {
      const i = s < 0 ? joints.left : joints.right
      const foot = this.motion.feet[s < 0 ? 0 : 1]
      const airborne = !grounded
      if (showcase) ankle.set(s * (crouched ? 180 : 155), 81, s * (124 + 15 * role))
      else if (airborne) ankle.set(s * 144, 81 + (s < 0 ? 94 : 193), s * 44 - 59)
      else this.motion.local(s < 0 ? 0 : 1, p.position, yaw, ankle)
      this.bones[i + 4].position.copy(ankle)
      const swing = foot.planted ? 0 : Math.sin(foot.swing * Math.PI)
      this.bones[i + 4].rotation.set(-swing * 0.24 - (airborne ? 0.32 : 0),
        showcase ? s > 0 ? -0.33 : 0.12 : foot.yaw - yaw, s * swing * 0.025)
    }
    this.solveLimbs(id, strideWeight)
  }

  /** Only a visible, live operator can start a fall. A seek or a new observer never creates a body. */
  down(slot: number, now: number) {
    if (!this.root.visible || now < this.lastPose || (!this.fall && now - this.lastPose > 250)) return false
    const [spine, skull, grip] = this.bones
    const weak = this.bones[joints.weak]
    const left = this.bones[joints.left + 4], right = this.bones[joints.right + 4]
    this.fall ??= new Fall(now, slot, this.root.position, spine, skull, grip, weak, left, right)
    hand.set(this.lastWeapon ? -32 : -180, -48, -support[this.lastWeapon])
    const tip = this.fall.sample(now, this.root.position, spine, skull, grip, weak, hand, left, right)
    if (tip === undefined) {
      this.root.visible = false
      return false
    }
    this.solveLimbs(this.lastWeapon, this.motion.weight * (1 - tip), tip)
    return true
  }

  private solveLimbs(id: number, strideWeight: number, fall = 0) {
    const spine = this.bones[joints.spine], grip = this.bones[joints.grip]
    const weak = this.bones[joints.weak], strong = this.bones[joints.strong]
    const knife = id === 0
    for (const s of sides) {
      const i = s < 0 ? joints.left : joints.right
      shoulder.set(s * 194, -25, 0).applyQuaternion(spine.quaternion).add(spine.position)
      const glove = s < 0 ? weak : strong
      hand.set(s * (knife && s < 0 ? 180 : 34), -53, (s < 0 ? -support[id] : 0) + 27)
        .applyQuaternion(glove.quaternion).add(glove.position)
        .applyQuaternion(grip.quaternion).add(grip.position)
      // Two-link elbow IK. Project a downward/outward pole onto the bend plane.
      axis.subVectors(hand, shoulder)
      const distance = Math.max(1, axis.length())
      axis.multiplyScalar(1 / distance)
      bend.set(s * ((s < 0 ? 0.57 : 0.71) + fall * 0.58), -1 + fall * 1.49, 0.37 + fall * 0.38)
      bend.addScaledVector(axis, -axis.dot(bend)).normalize()
      const a = Math.min(distance * 0.72, distance / 2 + (304 ** 2 - 284 ** 2) / (2 * distance))
      elbow.copy(shoulder).addScaledVector(axis, a).addScaledVector(bend, Math.sqrt(Math.max(1225, 304 ** 2 - a ** 2)))
      segment(this.bones[i], shoulder, elbow, 299)
      segment(this.bones[i + 1], elbow, hand, 300)

      hip.set(s * 88, -467, 6).applyQuaternion(spine.quaternion).add(spine.position)
      hip.y -= strideWeight * 65
      ankle.copy(this.bones[i + 4].position)
      // Analytic two-link legs keep the knee on its anatomical bend plane.
      axis.subVectors(ankle, hip)
      const legDistance = Math.max(1, axis.length())
      axis.multiplyScalar(1 / legDistance)
      bend.set(s * (0.11 + this.stance * 0.25 + fall * 0.47), 0.69 * fall, -1)
      bend.addScaledVector(axis, -axis.dot(bend)).normalize()
      // Share a small reach correction over both segments rather than stretching a single calf.
      const reachScale = Math.max(1, legDistance / 828)
      const thigh = 425 * reachScale, shin = 419 * reachScale
      const along = Math.min(legDistance * 0.5 + (thigh ** 2 - shin ** 2) / (2 * legDistance), thigh * 0.998)
      knee.copy(hip).addScaledVector(axis, along)
        .addScaledVector(bend, Math.sqrt(Math.max(0, thigh ** 2 - along ** 2)))
      segment(this.bones[i + 2], hip, knee, 425)
      segment(this.bones[i + 3], knee, ankle, 419)
    }
  }
}
