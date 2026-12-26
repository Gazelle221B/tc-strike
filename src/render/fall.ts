import { Euler, Quaternion, Vector3 } from 'three/webgpu'
import type { Bone } from 'three/webgpu'
import { ramp } from '../game/handling'
import { mapData } from '../game/sim'

const turn = new Euler(), rotation = new Quaternion(), target = new Vector3(), offset = new Vector3()
const keep = (bone: Bone) => ({ position: bone.position.clone(), rotation: bone.quaternion.clone() })

/** A short, non-interactive fall from the last displayed pose. Never follows a dead player's snapshots. */
export class Fall {
  private readonly body: Quaternion
  private readonly head
  private readonly gun
  private readonly free
  private readonly heels
  private readonly pelvis = new Vector3()
  private readonly floor
  private readonly height
  private readonly contact
  private readonly side
  constructor(private readonly start: number, slot: number, position: Vector3,
    spine: Bone, skull: Bone, grip: Bone, weak: Bone, left: Bone, right: Bone) {
    this.side = slot % 2 ? -1 : 1
    this.body = spine.quaternion.clone()
    this.head = keep(skull)
    this.gun = keep(grip)
    this.free = keep(weak)
    this.heels = [keep(left), keep(right)]
    this.pelvis.set(0, -467, 6).applyQuaternion(spine.quaternion).add(spine.position)
    this.height = position.y
    this.floor = 0
    for (const { min, max } of mapData.solids) {
      if (position.x >= min[0] && position.x <= max[0] && position.z >= min[2] && position.z <= max[2]
        && max[1] <= position.y + 0.02) this.floor = Math.max(this.floor, max[1])
    }
    // A crouching player starts much closer to the ground.
    this.contact = Math.sqrt(Math.max(120, this.pelvis.y - 174) * 2 / 0.00981)
  }

  sample(now: number, position: Vector3, spine: Bone, skull: Bone, grip: Bone,
    weak: Bone, palm: Vector3, left: Bone, right: Bone) {
    const age = now - this.start
    const finish = this.contact + 146
    if (age < 0 || age >= finish + 70) return
    const side = this.side
    const impact = ramp(age, 0, 58) - ramp(age, 58, 194)
    const tip = ramp(age, 34, finish)
    const sink = Math.min(1, age / this.contact) ** 2
    const settle = ramp(age, this.contact, this.contact + 36) - ramp(age, this.contact + 36, finish)
    position.y = Math.max(this.floor, this.height - 4.905 * (age / 1000) ** 2)

    // Rotate around the pelvis rather than toppling a rigid character from the ankles.
    rotation.setFromEuler(turn.set(1.54, side * 0.48, -side * 0.18, 'YXZ'))
    spine.quaternion.slerpQuaternions(this.body, rotation, tip)
    spine.rotateX(impact * 0.12)
    target.set(side * 86, 174, 74).lerpVectors(this.pelvis, target, sink)
    target.y += 27 * settle
    offset.set(0, -467, 6).applyQuaternion(spine.quaternion)
    spine.position.copy(target).sub(offset)
    target.set(8, 214, -16).applyQuaternion(spine.quaternion).add(spine.position)
    skull.position.lerpVectors(this.head.position, target, ramp(age, 0, 110))
    skull.quaternion.slerpQuaternions(this.head.rotation, rotation, tip)
    skull.rotateX(0.13 * impact)
    skull.rotateY(side * 0.24 * tip)

    // Lower the weapon beside the body. The support hand releases it independently.
    const loose = ramp(age, 12, finish - 32)
    target.set(381, -58, -376).add(spine.position)
    grip.position.lerpVectors(this.gun.position, target, loose)
    rotation.setFromEuler(turn.set(0.029, -0.43, -1.39, 'YXZ'))
    grip.quaternion.slerpQuaternions(this.gun.rotation, rotation, loose)
    grip.rotateX(0.18 * impact)
    const open = ramp(age, 30, finish - 82)
    rotation.copy(grip.quaternion).invert()
    target.set(-432, -55, -235).add(spine.position).sub(grip.position).applyQuaternion(rotation)
    weak.quaternion.slerpQuaternions(this.free.rotation, rotation, open)
    target.sub(offset.copy(palm).applyQuaternion(weak.quaternion))
    weak.position.lerpVectors(this.free.position, target, open)
    for (let i = 0; i < 2; i++) {
      const s = i * 2 - 1
      const heel = i ? right : left
      const slide = ramp(age, 63 + (side === s ? 58 : 0), finish)
      target.set(222 * s - side * 155, 96, -420 - s * side * 126)
      heel.position.lerpVectors(this.heels[i].position, target, slide)
      rotation.setFromEuler(turn.set(0.42, -s * 0.45, s * 0.13))
      heel.quaternion.slerpQuaternions(this.heels[i].rotation, rotation, slide)
    }
    return tip
  }
}
