import { CatmullRomCurve3, Mesh, Quaternion, Vector3 } from 'three/webgpu'
import type { Material } from 'three/webgpu'
import { Forge, ink } from './armoryGeometry'
import type { Point } from './armoryGeometry'

const suit = 0x263748, storm = 0x384a59, cloth = 0x30383d
const leather = 0x20272b, pad = 0x394146, edge = 0x535953
const coyote = 0x766d56, thread = 0x77796d, tag = 0xab512e
const up = new Vector3(0, 1, 0)

/** A continuous leather envelope follows the curled skeleton and closes in a domed fingertip. */
function digit(g: Forge, points: Point[], size: number, detailed = true) {
  g.finish = 'leather'
  if (detailed) {
    const origin = new Vector3(...points[0])
    const q = new Quaternion().setFromUnitVectors(up,
      new Vector3(...points[points.length - 1]).sub(origin).normalize())
    const inverse = q.clone().invert()
    const curve = new CatmullRomCurve3(points.map(p => new Vector3(...p)), false, 'centripetal')
    // Joint waists and a rounded distal pad avoid the exposed caps of separate finger cylinders.
    const profile = [[0, 0.8], [0.06, 1], [0.19, 0.99], [0.3, 0.91], [0.37, 0.94],
      [0.49, 0.88], [0.6, 0.81], [0.69, 0.83], [0.79, 0.77], [0.87, 0.69],
      [0.93, 0.52], [0.975, 0.29], [1, 0.035]]
    const sections: [number, number, number, number, number][] = profile.map(([t, width]) => {
      const p = curve.getPoint(t).sub(origin).applyQuaternion(inverse)
      return [p.y, size * width, size * width * 0.88, p.x, p.z]
    })
    g.loft(leather, points[0], sections, 10, q)
  }
  for (let i = 1; i < points.length; i++) {
    const a = new Vector3(...points[i - 1]), b = new Vector3(...points[i])
    const length = a.distanceTo(b)
    const q = new Quaternion().setFromUnitVectors(up, b.sub(a).normalize())
    const w = size * (1 - (i - 1) * 0.12)
    if (!detailed) {
      g.loft(leather, points[i - 1], [[-w * 0.22, w * 0.74, w * 0.74], [w * 0.17, w, w * 0.88],
        [length - w * 0.2, w * 0.87, w * 0.79], [length + w * 0.15, w * 0.52, w * 0.58]], 6, q)
      continue
    }
    // Reinforcement tapers into the leather before the rounded fingertip.
    const lift = new Vector3(0, 0, w * 0.35).applyQuaternion(q)
    const at = new Vector3(...points[i - 1]).add(lift).toArray() as Point
    g.finish = 'fabric'
    g.loft(i === 1 ? pad : cloth, at, [[w * 0.15, w * 0.37, w * 0.1],
      [length * 0.35, w * 0.61, w * 0.18], [length * 0.62, w * 0.6, w * 0.18],
      [length - w * 0.22, w * 0.25, w * 0.08]], 8, q)
    g.finish = 'leather'
    if (i < points.length - 1) {
      for (const t of [0.69, 0.8]) {
        const p = new Vector3(-w * 0.25, length * t, w * 0.43).applyQuaternion(q).add(a)
        const end = new Vector3(w * 0.25, length * t - 1.4, w * 0.43).applyQuaternion(q).add(a)
        g.span(ink, p.toArray() as Point, end.toArray() as Point, 1.2, 0.7, 5)
      }
    }
  }
}

/** Short warm saddle stitches follow the curved, exposed side of the dorsal panel. */
function gloveSeam(g: Forge, x: number, y: number, z: number, side: number) {
  g.finish = 'fabric'
  for (let i = 0; i < 9; i++) {
    const h = -25 + i * 5
    const swell = 26.2 + 2.4 * Math.sin((i + 1) / 10 * Math.PI)
    for (const dz of [11, 16]) {
      g.span(coyote, [x + side * swell, y + h, z + dz],
        [x + side * (swell + 0.15), y + h + 2.1, z + dz - 0.8], 0.85, 0.7, 5)
    }
  }
}

function sleeve(g: Forge, wrist: Point, elbow: Point, signature = false) {
  const axis = new Vector3(...elbow).sub(new Vector3(...wrist))
  const q = new Quaternion().setFromUnitVectors(up, axis.clone().normalize())
  const length = axis.length()
  const local = (x: number, y: number, z: number): Point => new Vector3(x, y, z).applyQuaternion(q)
    .add(new Vector3(...wrist)).toArray() as Point
  g.finish = 'fabric'
  // Loose field fabric gathers above a snug glove cuff; the profile is deliberately asymmetric.
  g.loft(suit, wrist, [[-5, 69, 65], [31, 79, 74], [49, 97, 83, -2, 0], [65, 105, 93, -4, 1],
    [78, 97, 90, -2, 0], [98, 119, 108, 0, 3], [121, 117, 111, -3, 2],
    [length * 0.59, 132, 122, -4, 4], [length * 0.79, 143, 138, -2, 3], [length, 156, 149]], 14, q)
  g.loft(cloth, wrist, [[-9, 69, 65], [0, 78, 72], [29, 82, 76], [39, 77, 73]], 12, q)
  // Soft binding at the cuff, and a coyote webbing closure on its exposed back.
  g.finish = 'tape'
  g.loft(ink, wrist, [[-5, 79, 74], [2, 80, 75]], 12, q)
  g.loft(coyote, local(0, 0, 35), [[8, 52, 5], [14, 57, 7], [27, 55, 7], [31, 48, 4]], 8, q)
  g.loft(cloth, local(12, 0, 39), [[11, 24, 5], [26, 24, 5]], 8, q)
  g.finish = 'fabric'
  // Longitudinal double seams and short tapered compression folds, never complete space rings.
  for (const s of [-1, 1]) {
    g.span(storm, local(s * 29, 45, 32), local(s * 43, length * 0.73, 49), 2, 2, 6)
    for (let i = 0; i < 5; i++) {
      const y = 69 + i * 31
      const z = 43 + i * 3
      g.span(storm, local(s * 27, y, z), local(s * 5, y + 8, z + 8), 3.4, 0.8, 6)
      g.span(ink, local(s * 25, y - 3, z), local(s * 8, y + 3, z + 6), 1.1, 0.6, 5)
    }
  }
  for (let i = 0; i < 7; i++) {
    const x = -20 + i * 6
    g.span(thread, local(x, 12, 40), local(x + 2, 14, 40.5), 0.8, 0.8, 5)
  }
  if (signature) {
    g.finish = 'tape'
    g.loft(coyote, local(-37, 0, 4), [[8, 3, 19], [13, 7, 26], [27, 7, 26], [31, 3, 19]], 8, q)
    g.loft(tag, local(-40, 0, 5), [[18, 2, 18], [23, 3, 18]], 6, q)
    for (let i = 0; i < 4; i++) {
      g.span(thread, local(-40, 13 + i * 4, -3), local(-40.3, 15 + i * 4, -3), 0.9, 0.75, 5)
    }
    // Small folded identification tab, stitched into the closure rather than a glowing gadget.
    g.finish = 'tape'
    g.loft(tag, local(-25, 0, 38), [[17, 10, 3], [36, 11, 3], [43, 9, 4]], 6, q)
    g.span(thread, local(-28, 22, 40), local(-22, 22, 40), 0.9, 0.9, 5)
    g.finish = 'fabric'
  }
}

function grip(g: Forge, x: number, y: number, z: number, side: number, trigger: boolean, detailed = true,
  extended = false, operating = false) {
  g.finish = 'leather'
  const palmProfile: [number, number, number, number?, number?][] = [
    [-48, 31, 49, side * 3, 10], [-31, 48, 70, 0, 5], [9, 53, 83],
    [32, 46, 73, -side * 2, -2], [43, 29, 49, -side * 3, 0],
  ]
  if (detailed) palmProfile.push([48, 17, 31, -side * 4, 1], [50, 2, 5, -side * 4, 2])
  g.loft(leather, [x, y, z], palmProfile, detailed ? 12 : 8)
  g.finish = 'fabric'
  // A curved dorsal panel narrows toward the wrist and remains continuous with the palm.
  g.loft(cloth, [x + side * 19, y, z + 3], [[-36, 12, 40], [-18, 20, 59], [19, 22, 65], [34, 12, 42]], detailed ? 10 : 6)
  for (let i = 0; i < 4; i++) {
    const h = y + 29 - i * 20
    const index = trigger && i === 0
    // The backstrap sweeps rearward under the ring and little fingers.
    const back = (i - 1) * 3.5
    const finger: Point[] = operating
      ? [[x, h, z - 20], [x - side * 10, h + 2, z - 38], [x - side * 36, h + 3, z - 39],
        [x - side * 47, h - 3, z - 20]]
      : trigger && !index
        ? [[x - 2, h - 4, z - 13 + back], [x - 12, h - 5, z - 30 + back],
          [x - 48, h - 5, z - 29 + back], [x - 60, h - 8, z + 6 + back]]
        : [[x - side * 2, h, z - 25], [x - side * 14, h + 1, z - (index ? 56 : 47)],
          [x - side * (detailed ? 48 : 37), h - (index ? 2 : 0), z - (index ? 63 : 47)],
          [x - side * (detailed ? 60 : 48), h - 2, z - (index ? 47 : 24)]]
    digit(g, finger, (detailed ? 23 : 21) - i * (detailed ? 0.9 : 1.2), detailed)
    if (detailed) {
      g.finish = 'rubber'
      g.loft(pad, [x + side * 25, h, z - 15], [[-8, 5, 16], [-5, 11, 25],
        [1, 13, 29], [5, 10, 25], [8, 5, 16]], 10)
      g.finish = 'fabric'
      g.span(edge, [x + side * 28, h - 5, z - 20], [x + side * 29, h + 4, z - 20], 1, 0.8, 5)
    }
  }
  if (!extended) digit(g, operating
    ? [[x - side * 2, y + 19, z + 14], [x - side * 16, y + 36, z + 9], [x - side * 29, y + 35, z - 6],
      [x - side * 31, y + 27, z - 24]]
    : [[x - side * 2, y + 16, z + 26], [x - side * 30, y + 31, z + 32],
    [x - side * 51, y + 38, z + 13], [x - side * 54, y + 32, z - 15]], 26, detailed)
  if (detailed) {
    gloveSeam(g, x, y, z, side)
    g.finish = 'fabric'
    for (const dz of [-7, 7]) g.span(edge, [x + side * 29, y - 25, z + dz], [x + side * 30, y + 15, z + dz - 3], 1.1, 0.9, 5)
  }
}

function cradle(g: Forge, z: number, operating = false) {
  g.finish = 'leather'
  g.loft(leather, [-43, -36, z + 7], [[-35, 33, 57, -3, 15], [-22, 53, 77], [8, 61, 97],
    [28, 43, 80], [34, 24, 57], [37, 3, 10]], 12)
  g.finish = 'fabric'
  g.loft(cloth, [-65, -35, z + 9], [[-25, 9, 48], [-12, 17, 79], [17, 17, 83], [25, 10, 65]], 10)
  for (let i = 0; i < 4; i++) {
    const at = z - 31 + i * 22
    digit(g, operating
      ? [[-42, -38, at], [-17, -41, at - 1], [12, -27, at - 3], [15, -5, at - 5]]
      : [[-42, -38, at], [-10, -57, at - 2], [22, -47, at - 3], [34, -15, at - 6]], 23 - i * 1.5)
    g.finish = 'rubber'
    g.loft(pad, [-66, -28, at + 2], [[-13, 8, 11], [-7, 15, 18], [9, 16, 18], [13, 8, 11]], 8)
    g.finish = 'fabric'
    g.span(edge, [-73, -35, at - 3], [-74, -20, at - 3], 1, 0.8, 5)
  }
  digit(g, operating
    ? [[-52, -19, z + 24], [-46, 0, z + 6], [-34, 3, z - 19], [-15, -4, z - 26]]
    : [[-58, -18, z + 35], [-59, 5, z + 11], [-46, 18, z - 19], [-33, 16, z - 43]], 27)
  g.finish = 'fabric'
  g.span(edge, [-73, -47, z + 31], [-74, -23, z + 18], 1.3, 0.8, 5)
}

/** Keep the cuff on the wrist while a hand moves independently from its elbow. */
function forearm(material: Material, wrist: Point, elbow: Point, left: boolean) {
  const g = new Forge()
  sleeve(g, wrist, elbow, left)
  const pivot = new Vector3(...wrist)
  const axis = new Vector3(...elbow).sub(pivot).normalize()
  const mesh = new Mesh(g.geometry().translate(-wrist[0], -wrist[1], -wrist[2]), material)
  mesh.position.copy(pivot)
  return { mesh, pivot, axis, left }
}

export function hands(id: number, support: number, material: Material) {
  const sleeves: ReturnType<typeof forearm>[] = []
  const right = new Forge(), left = new Forge()
  const pinch = id === 4 ? new Forge() : undefined
  const hook = id > 0 && id < 4 ? new Forge() : undefined
  if (id === 0) {
    sleeve(right, [48, -19, 18], [128, -286, 222])
    right.finish = 'leather'
    right.loft(leather, [29, 0, 6], [[-37, 33, 72], [-24, 52, 95], [19, 52, 98], [37, 32, 73]], 12)
    for (let i = 0; i < 4; i++) {
      const z = -30 + 23 * i
      digit(right, [[28, -9, z], [0, -26, z], [-23, -13, z], [-26, 13, z - 3]], 23 - i)
    }
    digit(right, [[33, 23, 34], [13, 36, 9], [-11, 34, -11], [-24, 21, -33]], 26)
    sleeve(left, [-404, -55, -38], [-535, -245, 190], true)
    left.finish = 'leather'
    left.loft(leather, [-395, -39, -79], [[-28, 43, 62], [-17, 69, 92], [10, 72, 101],
      [27, 57, 87], [35, 35, 65], [39, 3, 10]], 12)
    left.finish = 'fabric'
    left.loft(cloth, [-395, -21, -82], [[-8, 52, 65], [1, 61, 74], [11, 47, 64]], 10)
    left.finish = 'rubber'
    for (let i = 0; i < 4; i++) {
      left.loft(pad, [-367 - 18 * i, -25, -108], [[-7, 9, 16], [-1, 15, 24],
        [5, 14, 23], [9, 7, 14]], 10)
    }
    left.finish = 'fabric'
    for (let i = 0; i < 8; i++) {
      left.span(coyote, [-418 + i * 6, -10, -76], [-416 + i * 6, -9.5, -75], 0.9, 0.7, 5)
    }
    for (let i = 0; i < 4; i++) {
      const x = -367 - 18 * i
      digit(left, [[x, -31, -110], [x - 3, -20 + i * 4, -141 + i * 5],
        [x, -27 + i * 3, -165 + i * 7], [x + 3, -40 + i * 3, -177 + i * 9]], 20 - i)
    }
    digit(left, [[-374, -40, -69], [-347, -30, -81], [-332, -30, -103], [-330, -40, -121]], 25)
  } else {
    if (id === 4) sleeves.push(forearm(material, [45, -91, 51], [175, -194, 310], false))
    else sleeve(right, [45, -91, 51], [175, -194, 310])
    grip(right, 33, -69, 3, 1, true)
    if (pinch) grip(pinch, 33, -69, 3, 1, true, true, false, true)
    if (id === 1 || id === 2) {
      const x = id === 1 ? -39 : -32
      const z = id === 1 ? -17 : -support
      sleeves.push(forearm(material, [x - 22, -95, z + 32], [-337, -215, 207], true))
      for (const g of [left, hook!]) {
        const operating = g === hook
        grip(g, x, id === 1 ? -72 : -81, z, -1, false, true, id === 1, operating)
        if (id === 1) {
          // Thumb slides across the rear serrations while the fingertips pinch the far side.
          digit(g, operating
            ? [[-48, -59, -8], [-45, -39, -19], [-32, -30, -28], [-15, -28, -46]]
            : [[-48, -59, -8], [-45, -41, -43], [-32, -33, -72], [-27, -31, -97]], 23)
          g.finish = 'leather'
          g.loft(leather, [-46, -54, -21], [[-16, 28, 72], [-5, 35, 71], [6, 31, 63], [12, 20, 49]], 12, [0.15, 0, 0.12])
          g.finish = 'fabric'
          g.span(edge, [-61, -46, -7], [-52, -41, -40], 1.6, 1.35, 6)
        }
      }
    } else {
      const z = -support
      sleeves.push(forearm(material, [-66, -68, z + 40], [-336, -208, 159], true))
      cradle(left, z)
      if (hook) cradle(hook, z, true)
    }
  }
  const offhand = left.geometry()
  // Preserve the balance-hand pivot consumed by the existing knife slash animation.
  if (!id) offhand.translate(395, 39, 79)
  const firing = right.geometry()
  for (const [base, fingers] of [[firing, pinch], [offhand, hook]] as const) {
    if (!fingers) continue
    const pose = fingers.geometry()
    base.morphAttributes.position = [pose.getAttribute('position')]
    base.morphAttributes.normal = [pose.getAttribute('normal')]
  }
  return { strong: new Mesh(firing, material), weak: new Mesh(offhand, material), sleeves }
}

/** Shared weapon-space sockets; operator arm segments meet the glove at these centres. */
export function worldHands(g: Forge, id: number, support: number, joints?: { strong: number; weak: number }): void {
  grip(joints ? g.part(joints.strong) : g, 32, -53, 0, 1, id !== 0, false)
  grip(joints ? g.part(joints.weak) : g, id === 0 ? -180 : -32, -48, -support, -1, false, false)
  g.finish = 'auto'
}
