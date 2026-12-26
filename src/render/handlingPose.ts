import { Quaternion, Vector3 } from 'three/webgpu'
import type { Group } from 'three/webgpu'
import { boltCycle, magazine, rackPull, ramp } from '../game/handling'
import { support } from './armory'
import type { buildWeapon } from './armory'
import { cycleAction } from './cycle'

type Assembly = ReturnType<typeof buildWeapon>
const origin = new Vector3(), target = new Vector3(), contact = new Vector3()
const q = new Quaternion()
const mix = (a: number, b: number, f: number) => a + (b - a) * f

/** Move empty and fresh magazines along separate paths. All distances are in weapon-space mm. */
function exchange(rig: Assembly, id: number, empty: boolean, t: number) {
  const clip = rig.clip!, spent = rig.spent!
  const sidearm = id === 1
  const seated = empty ? magazine.dryIn : magazine.in
  const draw = empty ? 0.27 : 0.415
  const loose = ramp(t, magazine.out, draw)
  const lift = ramp(t, draw, seated)
  const travel = 1 - lift
  const depth = sidearm ? 33 : id === 2 ? 16 : id === 3 ? -40 : -14

  // A dry magazine falls free. A partial one goes down to the carrier with the support hand.
  const drop = Math.max(0, t - magazine.out)
  spent.visible = empty && drop < 0.28
  if (spent.visible) {
    const fall = drop * (id === 4 ? 1.65 : 1.35)
    const clear = ramp(fall, 0.076, 0.23)
    spent.position.set(54 * clear, -fall * (780 + 4905 * fall), depth * ramp(fall, 0, 0.11) + 57 * clear)
    spent.rotation.set(0.38 * clear, 0.3 * clear, 0.51 * clear)
  }
  clip.visible = !empty || t >= draw
  const distance = t >= draw ? travel : empty ? ramp(t, 0.028, draw) : loose
  const angle = ramp(distance, 0.31, 1)
  const side = empty ? -1 : 1 - 2 * ramp(t, draw - 0.065, draw + 0.065)
  clip.position.set(side * 77 * angle, -distance * (sidearm ? 338 : 367), depth * Math.min(1, distance * 3) + 54 * angle)
  clip.rotation.set(0.19 * angle, -side * 0.24 * angle, -side * 0.27 * angle)
  return seated
}

/** Track the actual magazine, then let the fingers catch the slide serrations or side lever. */
function supportHand(rig: Assembly, id: number, empty: boolean, t: number, seated: number) {
  const { weak, clip, lever, slide } = rig
  const sidearm = id === 1, cradle = id >= 3
  const rack = empty && id < 4
  const handle = rack ? ramp(t, seated + 0.015, magazine.catch) : 0
  const pull = rack ? rackPull(t) : 0
  if (lever) lever.position.z = (id === 2 ? 44 : 46) * pull
  const reach = ramp(t, 0.012, magazine.out)
  const release = rack ? ramp(t, magazine.pull, magazine.grip)
    : ramp(t, seated + 0.035, id === 4 && empty ? 0.71 : 0.94)
  const grip = reach - release
  if (weak.morphTargetInfluences) weak.morphTargetInfluences[0] = handle * grip
  if (grip <= 0) {
    weak.position.setScalar(0)
    weak.quaternion.identity()
    return
  }

  // A barrel cradle turns ninety degrees to surround a vertical magazine.
  origin.set(0, sidearm ? -68 : cradle ? -11 : -81, sidearm ? -32 : -support[id] - (cradle ? 0 : 16))
  target.set(0, sidearm ? -163 : id === 4 ? -95 : -131, sidearm ? 32 : id === 2 ? -131 : id === 3 ? -159 : -145)
    .applyQuaternion(clip!.quaternion).add(clip!.position)
  if (empty && t < 0.27) {
    // The old mag falls to the right of the hand reaching for the pouch.
    const down = ramp(t, 0.035, 0.27)
    target.x -= 116 * Math.sin(Math.PI * down)
  }
  if (rack) {
    const at = sidearm ? slide!.position.z : lever!.position.z
    contact.set(sidearm ? -7 : -61, sidearm ? 21 : 16, (sidearm ? 7 : id === 2 ? -179 : -183) + at)
    target.lerp(contact, handle)
    target.x -= Math.sin(Math.PI * handle) * 90
  }
  const arc = Math.sin(Math.PI * grip)
  target.lerpVectors(origin, target, grip)
  target.x -= arc * (sidearm ? 72 : 67)
  target.y -= arc * (sidearm ? 12 : 31)
  target.z += arc * 22
  const wrist = cradle ? Math.PI / 2 : 0
  weak.rotation.set((wrist + mix(0.025, sidearm ? 0.39 : -0.35, handle)) * grip,
    mix(-0.06, sidearm ? -0.36 : 0.12, handle) * grip, mix(0.03, sidearm ? 0.52 : 0.26, handle) * grip, 'ZYX')
  weak.quaternion.premultiply(q.identity().slerp(clip!.quaternion, grip * (1 - handle)))
  weak.position.copy(target).sub(origin.applyQuaternion(weak.quaternion))
}

function boltHand(rig: Assembly, hand: number) {
  const { strong, slide } = rig
  // The centre of the palm follows the knob through both rotation and translation.
  strong.morphTargetInfluences![0] = hand
  origin.set(3, -50, -18)
  target.set(76, -23, 38).applyQuaternion(slide!.quaternion).add(slide!.position)
  const arc = Math.sin(Math.PI * hand)
  target.lerpVectors(origin, target, hand)
  target.x += 36 * arc
  target.y += 12 * arc
  target.z += 22 * arc
  strong.rotation.set(0.19 * hand, 0.52 * hand,
    (-0.33 + 0.22 * slide!.rotation.z) * hand, 'ZYX')
  strong.position.copy(target).sub(origin.applyQuaternion(strong.quaternion))
}

function sleeves(rig: Assembly, group: Group, weight: number) {
  for (const { mesh, pivot, axis, left } of rig.sleeves) {
    const glove = left ? rig.weak : rig.strong
    mesh.position.copy(pivot).applyQuaternion(glove.quaternion).add(glove.position)
    mesh.quaternion.identity()
    if (!weight) continue
    // Keep the elbow below the frame while wrists translate and the weapon rolls.
    target.set(left ? -0.29 : 0.37, -0.37, -0.035).sub(group.position).multiplyScalar(1000)
      .applyQuaternion(q.copy(group.quaternion).invert()).sub(mesh.position).normalize()
    mesh.quaternion.slerp(q.setFromUnitVectors(axis, target), weight)
  }
}

/** Layer handling over the current recoil and walk pose. Never move the aiming camera. */
export function handleWeapon(rig: Assembly, group: Group, id: number, age: number, empty: boolean, t: number, reduced: boolean) {
  cycleAction(rig.slide!, id, age, empty, t, reduced)
  const seated = exchange(rig, id, empty, t)
  supportHand(rig, id, empty, t, seated)
  const sidearm = id === 1
  const { position: p, rotation: r } = group
  const raise = ramp(t, 0, 0.19) - ramp(t, empty ? 0.83 : 0.745, 1)
  const charge = empty && id < 4 ? ramp(t, seated, magazine.catch) - ramp(t, magazine.pull, 1) : 0
  const bump = ramp(t, seated - 0.036, seated) - ramp(t, seated, seated + 0.059)
  const release = ramp(t, 0.13, 0.18) - ramp(t, 0.18, 0.29)
  p.x = mix(p.x, sidearm ? 0.111 : 0.158, raise) - 0.013 * charge
  p.y = mix(p.y, sidearm ? -0.031 : -0.061, raise) + 0.013 * bump - 0.007 * release - 0.049 * charge
  p.z = mix(p.z, sidearm ? -0.506 : -0.535, raise) + 0.028 * charge
  r.set(mix(r.x, sidearm ? 0.05 : 0.026, raise) + bump * 0.048 - release * 0.028,
    mix(r.y, sidearm ? 0.48 : 0.51, raise) + (sidearm ? 0.23 : 0.11) * charge,
    mix(r.z, sidearm ? -0.70 : -0.83, raise) + charge * 0.57 + bump * 0.041)
  let roll = 0
  if (id === 4) {
    const action = boltCycle(age, empty, t)
    roll = reduced ? 0 : action.roll
    boltHand(rig, reduced ? 0 : action.hand)
    const stop = action.open * roll
    p.x = mix(p.x, 0.084, roll) - 0.010 * stop
    p.y = mix(p.y, -0.138, roll) - 0.009 * stop
    p.z = mix(p.z, -0.53, roll) + 0.018 * stop
    r.set(mix(r.x, 0.044, roll) - 0.044 * stop,
      mix(r.y, -0.28, roll) + 0.045 * stop, mix(r.z, 0.38, roll) + 0.064 * stop)
  }
  sleeves(rig, group, Math.max(roll, raise))
}
