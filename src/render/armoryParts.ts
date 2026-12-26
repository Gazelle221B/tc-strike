import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import type { Finish, Forge, Point } from './armoryGeometry'

// Muted service finishes. Bright paint is reserved for controls and sighting marks.
export const shade = 0x101316, char = 0x30363b, polymer = 0x3d444a, gunmetal = 0x535b62
export const parkerized = 0x7c858c, slate = 0x68727a, bare = 0xbfc4c6, sand = 0x9a8c72, olive = 0x65634a
export const bronze = 0x9a7446, brass = 0xb98b4a, signal = 0xe8562a, frost = 0x8fdfe6

export type Side = -1 | 1
export type Pair = [number, number]
/** z, width, top, bottom and an optional centre offset in X. Rear is positive. */
export type Station = readonly [z: number, width: number, top: number, bottom: number, x?: number]
/** z and diameter. Turning back on itself cuts a real bore. */
export type Turn = readonly [z: number, diameter: number]
type Slot = readonly [centre: number, length: number]

const quarter = Math.PI / 2
const square: Pair[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
const basis = (x: Vector3, y: Vector3, z: Vector3) =>
  new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z))
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1)
const sideways = basis(Z, X, Y)

function wound(rim: Pair[]) {
  let area = 0
  rim.forEach(([a, b], i) => {
    const [c, d] = rim[(i + 1) % rim.length]
    area += a * d - c * b
  })
  return area < 0 ? [...rim].reverse() : rim
}

// Cross-sections are normalised to their station. Positive V points up.
export const box = (u = 0.8, v = 0.8): Pair[] =>
  [[-u, -1], [u, -1], [1, -v], [1, v], [u, 1], [-u, 1], [-1, v], [-1, -v]]
/** Broad shoulders falling away from a narrow top deck. */
export const shoulder = (deck = 0.5, waist = 0.1, keel = 0.78, foot = -0.72): Pair[] => [
  [-keel, -1], [keel, -1], [1, foot], [1, waist], [(1 + deck) / 2 + 0.06, 0.74], [deck, 1],
  [-deck, 1], [-(1 + deck) / 2 - 0.06, 0.74], [-1, waist], [-1, foot],
]
/** A soft moulded section with a slight crown. */
export const moulded = (power = 0.52, count = 16): Pair[] => Array.from({ length: count }, (_, i) => {
  const a = (i + 0.5) * Math.PI * 2 / count
  const f = (n: number) => Math.sign(n) * Math.abs(n) ** power
  return [f(Math.cos(a)), f(Math.sin(a))]
})

/** Sculpting operations over a Forge. The coarse pass drops hidden cuts and fasteners. */
export class Smith {
  constructor(readonly g: Forge, readonly fine: boolean) {}

  coat(finish: Finish) {
    this.g.finish = finish
    return this
  }

  /** Lengthwise body with independently drawn top and bottom contours. */
  hull(color: number, stations: Station[], rim = box()) {
    const run = stations[0][0] > stations[stations.length - 1][0] ? [...stations].reverse() : stations
    this.g.loft(color, [0, 0, 0], run.map(([z, w, top, bottom, x = 0]) => [z, w, top - bottom, x, -(top + bottom) / 2]),
      rim.length, [quarter, 0, 0], wound(rim.map(([u, v]) => [u, -v])))
  }

  /** Plate cut to a convex side contour, listed as [z, y]. */
  slab(color: number, outline: Pair[], x: number, width: number, chamfer = 1.4) {
    const zs = outline.map(p => p[0]), ys = outline.map(p => p[1])
    const z0 = Math.min(...zs), z1 = Math.max(...zs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const w = z1 - z0, h = y1 - y0
    const rim = wound(outline.map(([z, y]) => [(z - z0) / w * 2 - 1, (y - y0) / h * 2 - 1]))
    const c = this.fine ? Math.min(chamfer, width * 0.45, w * 0.3, h * 0.3) : 0
    this.g.loft(color, [x, (y0 + y1) / 2, (z0 + z1) / 2], c ? [
      [-width / 2, w - 2 * c, h - 2 * c], [-width / 2 + c, w, h], [width / 2 - c, w, h], [width / 2, w - 2 * c, h - 2 * c],
    ] : [[-width / 2, w, h], [width / 2, w, h]], rim.length, sideways, rim)
  }

  /** Turned part. A path that starts rearward opens towards the player. */
  lathe(color: number, path: Turn[], x = 0, y = 0, segments = 20) {
    const rear = path[1][0] > path[0][0]
    const rings: Turn[] = []
    path.forEach(([z, d], i) => {
      const before = path[i - 1], after = path[i + 1]
      if (!before || !after || !this.fine) {
        rings.push([z, d])
        return
      }
      // Paired rings retain a crisp, narrow highlight at each shoulder.
      for (const next of [before, after]) {
        const reach = Math.hypot(next[0] - z, (next[1] - d) / 2)
        const t = Math.min(0.45, 0.5 / Math.max(reach, 0.01))
        rings.push([z + (next[0] - z) * t, d + (next[1] - d) * t])
      }
    })
    this.g.loft(color, [x, y, 0], rings.map(([z, d]) => [rear ? z : -z, d, d]),
      this.fine ? segments : Math.max(8, Math.round(segments * 0.36)), [rear ? quarter : -quarter, 0, 0])
  }

  /**
   * Mitred strip around a path, extruded across the weapon ('side', points are [z, y])
   * or along the bore ('front', points are [x, y]). Shear sweeps a front hoop rearward.
   */
  band(color: number, path: Pair[], plane: 'side' | 'front', at: number, width: number, thick: number,
    closed = false, chamfer = 1, shear = 0) {
    const e1 = plane === 'side' ? Z : X
    const axis = plane === 'side' ? X : Z
    const count = path.length
    const runs = closed ? count : count - 1
    const heading = (i: number) => {
      const a = path[(i + count) % count], b = path[(i + 1 + count) % count]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l] satisfies Pair
    }
    // The across direction in path coordinates follows heading x axis for either plane.
    const across = ([p, q]: Pair): Pair => plane === 'side' ? [-q, p] : [q, -p]
    const mitre = (i: number, run: number): number => {
      if (!closed && (i === 0 || i === count - 1)) return 0
      const n1 = across(heading(i - 1)), n2 = across(heading(i))
      const s = 1 + n1[0] * n2[0] + n1[1] * n2[1]
      const d = heading(run)
      return (n1[0] + n2[0]) / s * d[0] + (n1[1] + n2[1]) / s * d[1]
    }
    for (let i = 0; i < runs; i++) {
      const a = path[i], b = path[(i + 1) % count], d = heading(i)
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      const along = e1.clone().multiplyScalar(d[0]).addScaledVector(Y, d[1])
      const normal = new Vector3().crossVectors(along, axis)
      const start = mitre(i, i) * thick / l, end = mitre((i + 1) % count, i) * thick / l
      const rim = wound([[-1 - start, -1], [1 - end, -1], [1 + end, 1], [-1 + start, 1]])
      const mid = e1.clone().multiplyScalar((a[0] + b[0]) / 2).addScaledVector(Y, (a[1] + b[1]) / 2)
        .addScaledVector(axis, at)
      const c = this.fine ? Math.min(chamfer, thick * 0.3, width * 0.3) : 0
      const lift = [Y.dot(along) * shear, Y.dot(normal) * shear]
      const stations = c ? [[-width / 2, c], [-width / 2 + c, 0], [width / 2 - c, 0], [width / 2, c]] : [[-width / 2, 0], [width / 2, 0]]
      this.g.loft(color, mid.toArray(), stations.map(([s, cut]) => [s, l, thick - 2 * cut, s * lift[0], s * lift[1]]),
        4, basis(along, axis, normal), rim)
    }
  }

  /**
   * One flat of a shroud between two [x, y] corners. Slots are genuine openings with
   * clipped, optionally raked ends. Each edge may end at its own z.
   */
  flat(color: number, a: Pair, b: Pair, za: Pair, zb: Pair, thick: number, slots: Slot[] = [], rake = 0,
    low = 0.24, high = 0.78) {
    const direction = new Vector3(b[0] - a[0], b[1] - a[1], 0)
    const length = direction.length()
    direction.normalize()
    const q = basis(Z, direction, new Vector3().crossVectors(Z, direction))
    const ends = (t: number): Pair => [za[0] + (zb[0] - za[0]) * t, za[1] + (zb[1] - za[1]) * t]
    const strip = (from: number, to: number) => this.g.loft(color, [a[0], a[1], 0], [from, to].map(t => {
      const [front, rear] = ends(t)
      return [t * length, rear - front, thick, (front + rear) / 2, 0]
    }), 4, q, square)
    if (!slots.length) return strip(-0.02, 1.02)
    strip(-0.02, low)
    strip(high, 1.02)
    // Material left between consecutive openings.
    const cuts = [...slots].sort((m, n) => m[0] - n[0])
    const clip = Math.min(2.4, (high - low) * length * 0.28) / length
    for (let i = 0; i <= cuts.length; i++) {
      const web = (t: number, extra: number): [number, number, number, number, number] => {
        const [front, rear] = ends(t)
        const lean = rake * (t - (low + high) / 2)
        const start = i ? cuts[i - 1][0] + cuts[i - 1][1] / 2 + lean - extra : front
        const stop = i < cuts.length ? cuts[i][0] - cuts[i][1] / 2 + lean + extra : rear
        return [t * length, Math.max(0.4, stop - start), thick, (start + stop) / 2, 0]
      }
      this.g.loft(color, [a[0], a[1], 0], this.fine
        ? [web(low, 2.4), web(low + clip, 0), web(high - clip, 0), web(high, 2.4)] : [web(low, 0), web(high, 0)], 4, q, square)
    }
  }

  rod(color: number, a: Point, b: Point, d: number, end = d, sides = 10) {
    this.g.span(color, a, b, d, end, this.fine ? sides : 6)
  }

  /** Small flush hex-socket head. The dark annulus is its counterbore. */
  screw(x: number, y: number, z: number, d = 6) {
    if (!this.fine) return
    const s = Math.sign(x)
    this.coat('steel')
    this.rod(shade, [x - s * 2, y, z], [x + s * 0.15, y, z], d + 1.6, d + 1.6, 12)
    this.rod(parkerized, [x - s * 2, y, z], [x + s * 0.5, y, z], d, d - 0.8, 12)
    this.rod(shade, [x - s, y, z], [x + s * 0.65, y, z], d * 0.46, d * 0.46, 6)
  }

  /** Dovetailed accessory rail, with one lug per recoil slot. */
  rail(y: number, front: number, rear: number, color = char) {
    this.coat('paint')
    this.hull(shade, [[front, 18, y + 4.4, y - 1], [rear, 18, y + 4.4, y - 1]], box(0.9, 0.7))
    const pitch = this.fine ? 10.4 : 34
    const count = Math.floor((rear - front) / pitch)
    const inset = (rear - front - count * pitch) / 2
    const tee: Pair[] = [[-0.7, -1], [0.7, -1], [1, -0.05], [1, 0.3], [0.78, 1], [-0.78, 1], [-1, 0.3], [-1, -0.05]]
    for (let i = 0; i < count; i++) {
      const z = front + inset + (i + 0.5) * pitch
      const half = pitch * 0.27
      this.hull(color, [[z - half, 27, y + 9.4, y + 1.8], [z + half, 27, y + 9.4, y + 1.8]], tee)
    }
  }

  /** Moulded pistol grip, with raised side panels over a continuous moulded core. */
  grip(color: number, panel: number) {
    const { g } = this
    this.coat('polymer')
    g.loft(color, [0, 0, 0], [[-149, 41, 58, 0, 27], [-146, 46, 65, 0, 26], [-135, 46, 63, 0, 23], [-112, 42, 55, 0, 18],
      [-88, 43, 56, 0, 12], [-66, 41, 51, 0, 9], [-48, 38, 52, 0, 5], [-34, 40, 62, 0, 2], [-20, 42, 72, 0, 0]],
    8, undefined, moulded(0.72, this.fine ? 20 : 8))
    if (!this.fine) return
    this.coat('rubber')
    for (const s of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const y = -55 - i * 14, z = 7 + i * 3.1
        this.slab(panel, [[z - 15, y - 5], [z + 10, y - 8], [z + 17, y - 1], [z + 15, y + 4], [z - 11, y + 5]], s * 18.8, 6, 1.8)
      }
    }
  }

  /** Bowed guard and swept trigger, hung from a common underside. */
  trigger(color: number, y: number, blade = bare) {
    this.coat('polymer').band(color, [[-91, y + 2], [-91, -50], [-82, -62], [-66, -67], [-40, -66], [-18, -58]],
      'side', 0, 15, 5.5, false, 1.6)
    this.coat('steel').band(blade, [[-45, y + 4], [-49, -42], [-46, -52], [-51, -60]], 'side', 0, 9, 6, false, 1.6)
  }
}

/** Open reflex sight. Side braces, base cutouts and the hood stand clear of each other. */
export function reflex(s: Smith, z: number, y: number) {
  const { g, fine } = s
  const at = (points: Pair[]): Pair[] => points.map(([a, b]) => [z + a, y + b])
  // Cross-slot base with a visible quick-detach lever.
  s.coat('steel')
  s.hull(char, [[z - 40, 40, y + 5, y - 6], [z - 36, 46, y + 7, y - 7], [z + 34, 46, y + 7, y - 7], [z + 38, 40, y + 5, y - 6]],
    [[-0.66, -1], [0.66, -1], [1, -0.4], [1, 0.4], [0.86, 1], [-0.86, 1], [-1, 0.4], [-1, -0.4]])
  if (fine) {
    s.slab(parkerized, at([[-20, -4], [18, -4], [25, 0], [18, 4], [-20, 4]]), -25, 5, 1.2)
    s.rod(bare, [-29, y, z - 14], [-22, y, z - 14], 10, 10, 12)
    s.screw(-28.8, y, z - 14, 5)
  }
  s.coat('polymer')
  // Rear electronics deck falls towards the emitter ahead of the player.
  s.hull(gunmetal, [[z - 34, 48, y + 12, y + 7], [z - 8, 50, y + 13, y + 7], [z + 6, 52, y + 19, y + 7],
    [z + 32, 50, y + 22, y + 7], [z + 38, 44, y + 18, y + 9]], shoulder(0.62, 0.05, 0.9, -0.7))
  const arch: Pair[] = [[-26, 9], [-27, 44], [-21, 55], [-10, 60], [10, 60], [21, 55], [27, 44], [26, 9]]
  const lifted = arch.map(([a, b]): Pair => [a, y + b])
  s.band(char, lifted, 'front', z - 13, 34, 6, false, 1.5, -0.1)
  // Slim trim ring and rear shoulder give the window a machined edge.
  s.coat('steel')
  if (fine) s.band(parkerized, lifted.map(([a, b]): Pair => [a * 0.98, b - 0.4]), 'front', z + 4.6, 2.2, 4, false, 0.7)
  for (const side of [-1, 1]) {
    s.coat('polymer').band(char, at([[33, 14], [21, 21], [0, 43]]), 'side', side * 27, 6, 7, false, 1.3)
    if (fine) s.slab(bronze, at([[-23, 27], [-7, 27], [-4, 31], [-7, 35], [-23, 35]]), side * 29.7, 1.6, 0.5)
    if (fine) s.screw(side * 29.9, y + 18, z - 20, 5)
  }
  // Convex coated element, stacked as a dark mirror with a warm horizon and sky catch lights.
  s.coat('glass')
  const window: Pair[] = [[-23, 12], [23, 12], [24, 43], [18.5, 52], [9, 57], [-9, 57], [-18.5, 52], [-24, 43]]
  const lens = (color: number, depth: number, points: Pair[], shrink = 0.92) => {
    const cy = points.reduce((n, p) => n + p[1], 0) / points.length
    const rim = wound(points.map(([u, v]) => [u, cy - v]))
    g.loft(color, [0, y + cy, z + depth], [[-1.5, 2, 2], [0, 2, 2], [1.2, 2 * shrink, 2 * shrink]], rim.length,
      [quarter, 0, 0], rim)
  }
  lens(0x0b2530, -14, window, 0.96)
  lens(0x12414c, -12.6, [[-22, 33], [22, 33], [22, 43], [17, 50], [8, 55], [-8, 55], [-17, 50], [-22, 43]], 0.95)
  if (fine) {
    lens(0x246b73, -11.2, [[-20, 42], [18, 46], [15, 50], [7, 53.5], [-7, 53.5], [-15.5, 49.5]], 0.94)
  }
  s.coat('light')
  g.tube(signal, y + 34, z - 9.6, 3.2, 1.2, 0, 10)
  if (!fine) return
  s.rod(signal, [0, y + 13, z - 3], [0, y + 16, z - 6], 4, 3)
  // Two sealed buttons and a rear battery cap face the player.
  s.coat('rubber')
  for (const side of [-1, 1]) g.plate(shade, side * 10, y + 21.8, z + 20, 13, 3, 12, 1.4, 0.12)
  s.coat('steel').lathe(parkerized, [[z + 34, 17], [z + 39, 17], [z + 40.5, 15], [z + 40.5, 11], [z + 39.4, 10]], 0, y + 13, 18)
  g.plate(shade, 0, y + 13, z + 39.8, 9, 1.8, 1.4)
}

/** Long scope with turned tube, open split rings and recessed curved elements. */
export function telescope(s: Smith) {
  const { g, fine } = s
  const y = 108
  // One-piece bridge leaves daylight beneath the tube.
  s.coat('steel')
  s.hull(char, [[-184, 34, 60, 50], [-178, 42, 63, 48], [-30, 42, 63, 48], [-24, 34, 60, 50]], box(0.8, 0.5))
  for (const z of [-158, -52]) {
    s.hull(gunmetal, [[z - 13, 32, 84, 58], [z + 13, 32, 84, 58]], [[-1, -1], [1, -1], [0.72, 0], [0.9, 1], [-0.9, 1], [-0.72, 0]])
    const ring = Array.from({ length: fine ? 16 : 6 }, (_, i): Pair => {
      const a = (i + 0.5) * Math.PI * 2 / (fine ? 16 : 6)
      return [26 * Math.cos(a), y + 26 * Math.sin(a)]
    })
    s.band(gunmetal, ring, 'front', z, 23, 6, true, 1.4)
    for (const side of [-1, 1]) {
      s.slab(gunmetal, [[z - 11, y - 5], [z + 11, y - 5], [z + 11, y + 5], [z - 11, y + 5]], side * 31, 8, 1.2)
      if (fine) for (const dz of [-6, 6]) {
        s.rod(shade, [side * 31, y + 4, z + dz], [side * 31, y + 5.6, z + dz], 6, 6, 10)
        s.rod(bare, [side * 31, y + 4, z + dz], [side * 31, y + 6, z + dz], 4.4, 3.8, 8)
      }
    }
    if (fine) s.slab(shade, [[z - 12, y - 0.6], [z + 12, y - 0.6], [z + 12, y + 0.6], [z - 12, y + 0.6]], -31, 9, 0)
  }
  if (fine) for (const z of [-124, -104, -84]) s.slab(shade, [[z - 6, 53], [z + 4, 53], [z + 7, 60], [z - 3, 60]], 0, 42.8, 0)
  // Objective bell and main tube.
  s.coat('paint')
  s.lathe(char, [[26, 54], [8, 50], [0, 46], [-178, 46], [-190, 50], [-228, 70], [-236, 75], [-294, 75], [-298, 72],
    [-298, 66], [-284, 64]], 0, y, 28)
  s.coat('steel').lathe(bronze, [[-240, 76], [-245, 76.6], [-246, 76]], 0, y, 28)
  if (fine) {
    s.lathe(shade, [[-268, 75.6], [-270, 75.6]], 0, y, 28)
    s.lathe(parkerized, [[-12, 47], [-13, 48.6], [-19, 48.6], [-20, 47]], 0, y, 24)
  }
  s.coat('glass').lathe(0x15303c, [[-280, 64], [-286, 56], [-289, 36], [-290, 11]], 0, y, 24)
  // Magnification collar, with a throw lever at the player's thumb.
  s.coat('rubber').lathe(shade, [[32, 57], [30, 60], [10, 60], [8, 57]], 0, y, 28)
  if (fine) {
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12
      g.plate(polymer, 30 * Math.cos(a), y + 30 * Math.sin(a), 20, 2.8, 3.2, 17, 0.8, 0, a)
    }
    s.coat('steel')
    s.rod(gunmetal, [-20, y + 20, 20], [-31, y + 31, 20], 9, 7, 12)
    s.lathe(signal, [[34.7, 55], [34, 57], [33.3, 55]], 0, y, 28)
  }
  // Rear bell opens into a dark baffle before the ocular.
  s.coat('paint').lathe(char, [[34, 55], [38, 62], [56, 64], [61, 61], [61, 53], [48, 50]], 0, y, 32)
  s.coat('rubber').lathe(polymer, [[53, 63], [54, 66], [60, 65.4], [62.6, 62], [62.6, 56], [48.5, 53]], 0, y, 32)
  s.coat('steel')
  if (fine) s.lathe(gunmetal, [[48, 51.6], [52, 51.6], [52, 47.6], [48.8, 47]], 0, y, 32)
  s.coat('glass').lathe(0x0a1c28, [[48, 49], [51.4, 45], [53.6, 34], [54.9, 18], [55.2, 5]], 0, y, 32)
  if (fine) {
    // Off-axis reflected pupils and narrow coating arcs follow the crown.
    s.lathe(0x12384a, [[53, 32], [54.7, 28], [55.5, 15], [55.7, 4]], -2, y + 3, 28)
    s.lathe(0x07121a, [[54, 17], [55.9, 15], [56.2, 4]], 1, y - 1, 24)
    const arc = (r: number, from: number, to: number, n = 7) => Array.from({ length: n }, (_, i): Pair => {
      const a = from + (to - from) * i / (n - 1)
      return [r * Math.cos(a), y + r * Math.sin(a)]
    })
    s.band(0x79b8bd, arc(19, 1.85, 2.72), 'front', 53.6, 1.2, 2.4, false, 0)
    s.band(0x3b7f8c, arc(15.6, 1.95, 2.5), 'front', 54.6, 1.2, 1.3, false, 0)
    s.band(0x8a5a3c, arc(19.5, -1.25, -0.55), 'front', 53.4, 1.2, 1.4, false, 0)
  }
  // Exposed elevation and parallax drums, their caps separated by fine grooves.
  s.coat('steel')
  s.hull(gunmetal, [[-128, 42, 128, 88], [-122, 54, 133, 84], [-88, 54, 133, 84], [-82, 42, 128, 88]], box(0.55, 0.55))
  const drums: [Point, Point][] = [[[0, 130, -105], [0, 1, 0]], [[-24, y, -105], [-1, 0, 0]]]
  for (const [at, axis] of drums) {
    const p = (d: number): Point => [at[0] + axis[0] * d, at[1] + axis[1] * d, at[2] + axis[2] * d]
    if (fine) s.rod(shade, p(0), p(7), 34, 34, 20)
    s.rod(char, p(fine ? 11.4 : 0), p(25), 38, 36.5, 24)
    if (!fine) continue
    s.rod(char, p(5), p(10), 42, 42, 24)
    s.rod(bronze, p(10), p(11.4), 40, 40, 24)
    s.rod(gunmetal, p(25), p(27), 36.5, 31, 24)
    for (let i = 0; i < 20; i++) {
      const a = i * Math.PI / 10, u = 18.6 * Math.cos(a), v = 18.6 * Math.sin(a)
      const e = (d: number): Point => axis[1] ? [p(d)[0] + u, p(d)[1], p(d)[2] + v] : [p(d)[0], p(d)[1] + u, p(d)[2] + v]
      s.rod(gunmetal, e(13), e(23.5), 2.6, 2.4, 6)
    }
    s.rod(shade, p(26), p(27.3), 9, 9, 6)
  }
}
