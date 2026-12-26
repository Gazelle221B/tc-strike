import { Euler, Quaternion } from 'three/webgpu'
import { sides } from './armoryGeometry'
import type { Forge, Point } from './armoryGeometry'

export type Outline = [a: number, b: number][]
/** Position along the sweep, scale of both outline axes, then an offset of the outline in mm. */
export type Slice = [at: number, a: number, b?: number, da?: number, db?: number]
type Axis = 'x' | 'y' | 'z'

const lay = {
  x: new Quaternion().setFromEuler(new Euler(0, 0, -Math.PI / 2)),
  y: new Quaternion(),
  z: new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0)),
}

/**
 * Sweep a drawn silhouette along one axis. Outlines are [z, y] along x, [x, z] along y and [x, y] along z.
 * End caps fan from the first point, so that point must see the whole outline wherever a cap is exposed.
 */
export function sweep(g: Forge, color: number, axis: Axis, outline: Outline, slices: Slice[],
  at: Point = [0, 0, 0], turn: Point = [0, 0, 0]) {
  const flat = axis === 'x' ? outline.map(([z, y]) => [-y, z])
    : axis === 'z' ? outline.map(([x, y]) => [x, -y]) : outline.map(([x, z]) => [x, z])
  let area = 0
  flat.forEach(([u, v], i) => {
    const [p, q] = flat[(i + 1) % flat.length]
    area += u * q - p * v
  })
  const rim = area > 0 ? flat : [flat[0], ...flat.slice(1).reverse()]
  g.loft(color, at, slices.map(([t, a, b = a, da = 0, db = 0]) => axis === 'x' ? [t, 2 * b, 2 * a, -db, da]
    : axis === 'z' ? [t, 2 * a, 2 * b, da, -db] : [t, 2 * a, 2 * b, da, db]), rim.length,
  new Quaternion().setFromEuler(new Euler(...turn)).multiply(lay[axis]), rim)
}

/** Slices that round a side silhouette over to a given half width. Larger powers make squarer shoulders. */
export function crown(half: number, power: number, stations: number[], centre: [number, number] = [0, 0], reach = half): Slice[] {
  return [...stations.map(t => -t).reverse(), ...stations.filter(t => t)].map(t => {
    const s = (1 - Math.min(0.995, Math.abs(t)) ** power) ** (1 / power)
    return [t * reach, s, s, centre[0] * (1 - s), centre[1] * (1 - s)]
  })
}

/** Mirror slices that start at the body and run outwards, keeping the sweep order valid on the left. */
export const outward = (s: number, slices: Slice[]): Slice[] =>
  s > 0 ? slices : slices.map(([t, ...rest]): Slice => [-t, ...rest]).reverse()

/** Outer half of a faceted tube, for hard shells that sit over a limb. `u` faces +x. */
export const shellArc = [[-0.25, -1], [0.55, -0.9], [1, -0.42], [1, 0.42], [0.55, 0.9], [-0.25, 1]]

/** Small painted or bonded mark, turned to lie on a curved shell. Faces -z before the turn. */
function decal(g: Forge, color: number, outline: Outline, at: Point, turn: Point, depth = 5) {
  sweep(g, color, 'z', outline, [[-depth / 2, 0.94], [-depth / 2 + 1.5, 1], [depth, 1]], at, turn)
}

export interface Dress {
  cloth: number; fold: number; web: number; pouch: number; shell: number; trim: number; hood: number; heavy: number
  glass: number; mark: number
}

export const night = 0x0d121b, soot = 0x191e26, slate = 0x343c46, ash = 0x646b70, porcelain = 0xc4beb0
export const dress = (def: boolean): Dress => def ? {
  cloth: 0x4b5053, fold: 0x3b4043, web: 0x26272a, pouch: 0x655943, shell: 0x978a72, trim: 0x4d4b45, hood: 0x4a4335,
  heavy: 0x625a4a, glass: 0x1f1810, mark: 0xc9c0ae,
} : {
  cloth: 0x202a3b, fold: 0x182030, web: 0x14181f, pouch: 0x363d46, shell: porcelain, trim: 0x434b55, hood: 0x141b28,
  heavy: 0x3d4753, glass: 0x0b1a20, mark: 0xdcd8cc,
}

const ear: Outline = [[-34, 20], [-18, 42], [20, 42], [38, 18], [36, -26], [16, -50], [-16, -50], [-34, -28]]

/** Balaclava under every helmet. The fixed neck in the carrier keeps it closed through the whole pitch range. */
function face(g: Forge, d: Dress) {
  g.finish = 'fabric'
  g.loft(night, [0, 0, 0], [[-136, 92, 104, 0, 0], [-122, 134, 160, 0, -12],
    [-62, 182, 218, 0, -16], [0, 196, 222, 0, -8], [80, 168, 186, 0, 2]], 12)
  // Gathered cloth below the jaw.
  g.loft(d.fold, [0, -118, -2], [[-20, 112, 122], [-9, 138, 158], [2, 142, 168], [12, 130, 156]], 12, [0.1, 0, 0])
}

/** Sealed boarding helmet: thin brushed shell, wrap glass, separate jaw and one tall comms unit. */
function sealed(g: Forge, d: Dress, def: boolean) {
  const skull: Outline = [[-139, 33], [-149, 50], [-141, 82], [-116, 113], [-74, 137], [-18, 149], [42, 144], [94, 118],
    [128, 74], [141, 18], [134, -42], [112, -88], [82, -92], [58, -44], [30, 6], [-40, 26]]
  g.finish = 'paint'
  sweep(g, d.shell, 'x', skull, crown(129, 2.45, [0, 0.32, 0.6, 0.82, 0.97], [6, 34]))
  // Raised crown keel with a dark intake, then an offset squad stripe.
  const keel: Outline = [[-60, 100], [-151, 58], [-145, 84], [-119, 117], [-75, 141], [-18, 153], [42, 148], [97, 121], [132, 76], [145, 20], [100, 20]]
  sweep(g, d.shell, 'x', keel, [[-31, 0.975], [-25, 1], [25, 1], [31, 0.975]])
  sweep(g, -0.62, 'x', keel, [[-24, 0.99], [-22, 1.008], [-8, 1.008], [-6, 0.99]])
  g.finish = 'polymer'
  g.plate(soot, 8, 122, -113, 25, 9, 40, 3, -0.86)
  sweep(g, d.trim, 'x', [[60, -10], [147, 24], [149, -18], [140, -62], [122, -94], [90, -98], [70, -60]],
    [[-58, 0.95], [-50, 1], [50, 1], [58, 0.95]])
  g.plate(soot, 0, -40, 147, 40, 40, 16, 12, 0, 0, 4)

  // Recessed brow lamp, camera lens and side seals follow the helmet shell.
  g.finish = 'polymer'
  g.plate(soot, 0, 63, -149, 56, 28, 15, 5, 0.27, 0, 3)
  g.plate(d.trim, 0, 63, -156, 45, 20, 7, 2, 0.27)
  g.finish = 'steel'
  g.tube(ash, 63, -159, 18, 6, -10, 14)
  g.tube(night, 63, -162, 14, 3.5, -10, 14)
  g.finish = 'glass'
  g.tube(0x287484, 63, -164, 9, 2.4, -10, 14)
  g.finish = 'light'
  g.plate(0xaa5d29, 9, 63, -160.5, 12, 4.5, 4, 0.9)
  // The gasket makes the shadow line between brow, glass and cheek.
  g.finish = 'rubber'
  g.loft(soot, [0, 0, -14], [[24, 232, 258], [31, 240, 268], [40, 236, 262]], 20)
  g.finish = 'glass'
  g.loft(d.glass, [0, 0, -20], [[-74, 176, 210], [-46, 212, 242], [-8, 230, 256], [22, 232, 254], [34, 224, 244]], 22)
  g.finish = 'light'
  g.plate(def ? 0x8f6a35 : 0x2f8f93, 41, 19, -141, 30, 3, 5, 1, 0, 0, 0)

  g.finish = 'paint'
  const jaw: Outline = [[-140, -58], [-154, -66], [-158, -88], [-146, -118], [-114, -137], [-58, -134], [0, -106], [30, -54], [24, -16], [-10, -14], [-60, -34]]
  sweep(g, d.shell, 'x', jaw, crown(122, 2.3, [0, 0.24, 0.5, 0.78, 0.96], [18, -30]))
  sweep(g, d.trim, 'x', [[-118, -72], [-157, -70], [-164, -90], [-152, -120], [-124, -136], [-100, -120]],
    [[-25, 0.96, 0.9, -5, -9], [-19, 1], [19, 1], [25, 0.96, 0.9, -5, -9]])
  g.finish = 'polymer'
  for (let i = 0; i < 3; i++) {
    g.plate(night, 0, -84 - i * 11, -162 + i * 4, 30 - i * 4, 6.5, 10, 1)
    g.plate(ash, 0, -82 - i * 11, -167 + i * 4, 27 - i * 4, 1.4, 3)
  }
  for (const side of sides) {
    for (let i = 0; i < 3; i++) {
      const x = side * (37 + i * 8)
      g.plate(slate, x, -91, -153 + i * 3.9, 4.4, 22, 8, 1.5, 0.22, side * 0.26)
    }
    g.tube(slate, -74, -146, 11, 8, side * 54, 10)
    g.tube(ash, -74, -150, 5.5, 2, side * 54, 6)
  }
  for (const s of sides) {
    sweep(g, night, 'x', [[-20, 7], [24, -1], [18, -9], [-24, -1]], [[-4, 1], [4, 1]], [s * 63, -92, -124], [0, -s * 0.62, 0])
    // Cheek hinge, cup and a flat outer cover.
    g.finish = 'rubber'
    sweep(g, soot, 'x', ear, outward(s, [[-16, 1.05], [8, 1.12], [18, 0.98]]), [s * 122, -14, 22])
    g.finish = 'paint'
    sweep(g, d.trim, 'x', ear, outward(s, [[0, 0.86], [10, 0.8], [15, 0.62]]), [s * 137, -14, 22])
    g.finish = 'steel'
    g.span(ash, [s * 119, 38, 6], [s * 108, 86, 0], 17, 10, 6, 0.6)
  }
  g.finish = 'polymer'
  g.plate(slate, 143, 14, 40, 20, 62, 30, 5, -0.1, 0, 3)
  g.span(soot, [146, 40, 44], [149, 112, 56], 11, 8, 8)
  g.span(night, [149, 112, 56], [153, 196, 70], 5, 4, 6)
  g.span(soot, [136, -44, 2], [96, -98, -100], 9, 8, 6)
  g.finish = 'paint'
  // Attack slashes or defence bars follow the brow instead of floating over it.
  for (let i = 0; i < 2; i++) {
    if (def) decal(g, -0.72, [[-20, 5], [20, 5], [20, -5], [-20, -5]], [66, 90 - i * 16, -119 - i * 6], [0.5 - i * 0.14, -0.42, 0])
    else decal(g, -0.78, [[-13, 19], [-3, 19], [11, -17], [1, -17]], [54 + i * 18, 79, -131 + i * 7], [0.42, -0.36 - i * 0.12, 0])
  }
}

/** Recon hood: soft peaked cloth over a low liner, oversized aero goggles and a wrapped scarf. */
function recon(g: Forge, d: Dress, def: boolean) {
  g.finish = 'fabric'
  // Height, width, front and back. The front is squared off to meet the rolled face opening.
  const cowl = [[0.5, -1], [0.87, -0.86], [1, -0.4], [1, 0.08], [0.9, 0.5], [0.64, 0.81], [0.24, 0.98]]
  g.loft(d.hood, [0, 0, 0], [[-152, 172, -48, 102], [-112, 202, -70, 119], [-58, 232, -86, 132], [2, 246, -97, 139], [56, 242, -110, 132],
    [95, 220, -127, 113], [124, 172, -134, 82], [146, 106, -104, 44], [157, 42, -62, 4]].map(([y, w, front, back]) => [y, w, back - front, 0, (front + back) / 2]),
  14, undefined, [...cowl, ...cowl.map(([u, v]) => [-u, v]).reverse()])
  // Rolled opening, deliberately uneven so it reads as cloth rather than a ring.
  const lip: Point[] = [[-72, -122, -74], [-99, -62, -88], [-105, 6, -98], [-88, 68, -114], [-48, 104, -132], [2, 118, -139],
    [50, 102, -132], [87, 66, -116], [106, 2, -98], [97, -66, -88], [68, -124, -76]]
  for (let i = 1; i < lip.length; i++) g.span(d.hood, lip[i - 1], lip[i], 25 + i % 3 * 3, 26 + (i + 1) % 3 * 3, 7)
  // Pulled seams and rear drape.
  for (const s of sides) {
    g.span(d.fold, [s * 44, 139, -74], [s * 97, 82, 60], 15, 10, 6, 0.8)
    g.span(d.hood, [s * 96, -30, 34], [s * 72, -140, 58], 40, 34, 6, 0.8)
  }
  // Centre seam, drawcord and gathered nape stop the back from reading as a plain dome.
  const seam: Point[] = [[0, 154, -66], [0, 144, 36], [0, 98, 113], [0, 18, 140], [0, -62, 133], [0, -140, 104]]
  for (let i = 1; i < seam.length; i++) g.span(d.fold, seam[i - 1], seam[i], 13, 13, 4, 0.7)
  g.loft(d.fold, [0, -92, 24], [[-9, 196, 192], [0, 227, 226], [9, 203, 204]], 14, [0.2, 0, 0])

  // The mask is wrapped twice, crossing below the nose.
  g.loft(d.cloth, [0, -84, -26], [[-46, 104, 126], [-32, 144, 178], [-18, 162, 196], [-4, 157, 191], [4, 172, 211], [24, 180, 220], [44, 150, 180]], 14, [0.08, 0, 0.09])
  g.loft(d.fold, [0, -100, -26], [[-13, 154, 186], [0, 173, 213], [15, 152, 184]], 14, [-0.05, 0, -0.2])

  const lens: Outline = [[-10, 1], [-12, 32], [-4, 43], [44, 38], [44, -38], [-4, -43], [-12, -32]]
  const wrap = (w: number, h: number, z: number): Slice[] => {
    const right: Slice[] = [[9, 1, 0.6 * h, z, 9], [24, 1, 0.8 * h, z + 1, 4], [50, 1, h, z + 7], [80, 1, 0.92 * h, z + 23, 1], [98, 0.85, 0.6 * h, z + 47, 3]]
    return [...right.map(([x, ...rest]): Slice => [-x * w, ...rest]).reverse(), ...right.map(([x, ...rest]): Slice => [x * w, ...rest])]
  }
  g.finish = 'rubber'
  sweep(g, soot, 'x', lens, wrap(0.93, 1.12, -130), [0, 10, 0])
  g.finish = 'polymer'
  sweep(g, d.trim, 'x', lens, wrap(0.885, 1.02, -136), [0, 10, 0])
  g.finish = 'glass'
  sweep(g, def ? 0x34240f : 0x102c33, 'x', lens, wrap(0.82, 0.87, -142), [0, 10, 0])
  g.finish = 'fabric'
  g.loft(-0.5, [0, 16, 4], [[-12, 260, 246, 0, 18], [12, 260, 250, 0, 14]], 18, [-0.07, 0, 0])
  g.finish = 'polymer'
  for (const s of sides) g.plate(soot, s * 117, 13, -50, 20, 42, 30, 6, 0, 0, 3)
  // Low-profile headset on one side only.
  sweep(g, soot, 'x', ear, [[-8, 0.9], [12, 0.94], [20, 0.74]], [122, -26, 18])
  g.plate(slate, 144, -18, 20, 9, 40, 26, 6)
  g.span(soot, [143, -44, 0], [110, -88, -92], 9, 8, 6)
  g.span(night, [110, -88, -92], [66, -86, -134], 13, 18, 8)
  // Folded night optic mount above the brow.
  g.plate(soot, -26, 122, -118, 38, 30, 14, 6, -0.75, 0, 3)
  g.finish = 'paint'
  decal(g, -0.75, [[-17, 13], [13, 13], [19, -13], [-11, -13]], [-82, 94, -56], [0.2, 1.05, 0], 8)
}

/** Breaching helmet: planar shell, hard brow, side-mounted sensor and a single-canister respirator. */
function breacher(g: Forge, d: Dress, def: boolean) {
  const skull: Outline = [[-122, 30], [-163, 38], [-160, 56], [-134, 104], [-86, 139], [-8, 151], [66, 142], [118, 104],
    [146, 42], [150, -34], [140, -98], [98, -106], [74, -58], [44, -10], [-30, 16]]
  g.finish = 'paint'
  sweep(g, d.heavy, 'x', skull, crown(126, 3, [0, 0.38, 0.68, 0.87, 0.97], [8, 12]))
  // Bolted applique over the crown and an angular, overhanging brow.
  sweep(g, d.trim, 'x', [[-40, 100], [-136, 111], [-87, 146], [-8, 158], [68, 149], [112, 116], [60, 100]],
    [[-46, 0.965, 0.98], [-39, 1], [39, 1], [46, 0.965, 0.98]])
  sweep(g, d.trim, 'x', [[-110, 26], [-176, 30], [-173, 45], [-146, 86], [-120, 84]],
    [[-99, 0.7, 0.86, 8, -4], [-60, 0.93, 0.96], [-22, 1, 1, -2], [22, 1, 1, -2], [60, 0.93, 0.96], [99, 0.7, 0.86, 8, -4]])
  sweep(g, -0.66, 'x', [[-120, 50], [-175, 47], [-150, 86], [-122, 82]], [[-92, 0.765, 0.92, 3, 1], [-60, 0.94, 0.965], [-56, 0.945, 0.965], [-52, 0.9, 0.9, -3, 5]], [0, 2, -2])
  g.finish = 'glass'
  g.loft(def ? 0x35260f : 0x12303a, [0, 0, -22], [[-34, 192, 226], [-14, 210, 250], [18, 212, 254], [34, 204, 240]], 18)
  g.finish = 'rubber'
  g.loft(soot, [0, 0, -18], [[-46, 188, 224], [-38, 208, 252], [-29, 206, 248]], 18)

  const snout: Outline = [[-90, -60], [-126, -20], [-148, -34], [-168, -66], [-166, -96], [-142, -122], [-96, -134], [-50, -116], [-40, -40]]
  sweep(g, slate, 'x', snout, [[-82, 0.62, 0.74, -12, -20], [-62, 0.82, 0.9, -8, -8], [-34, 0.96, 0.98], [-16, 1], [16, 1], [34, 0.96, 0.98], [62, 0.82, 0.9, -8, -8], [82, 0.62, 0.74, -12, -20]])
  g.finish = 'polymer'
  g.plate(soot, 0, -80, -162, 40, 42, 22, 11, 0.04, 0, 5)
  for (let i = 0; i < 3; i++) g.plate(night, 0, -69 - i * 11, -175, 25, 5, 4, 1)
  // Canister on the support side, blanked inlet on the other.
  g.span(soot, [-50, -84, -128], [-92, -102, -168], 60, 64, 14)
  g.span(d.pouch, [-86, -99.5, -162], [-98, -104.6, -173.5], 69, 69, 14)
  g.span(night, [-98, -104.6, -173.5], [-101, -106, -176.5], 47, 43, 12)
  g.span(soot, [50, -84, -128], [68, -92, -147], 45, 40, 12)
  g.finish = 'fabric'
  for (const s of sides) {
    g.span(d.web, [s * 66, -54, -112], [s * 113, -22, -8], 24, 22, 6, 0.4)
    g.span(d.web, [s * 62, -102, -98], [s * 109, -62, 14], 22, 20, 6, 0.4)
  }
  for (const s of sides) {
    g.finish = 'paint'
    sweep(g, d.heavy, 'x', [[-66, 28], [40, 34], [66, 6], [58, -56], [24, -88], [-22, -72], [-60, -20]],
      outward(s, [[-10, 0.98], [8, 1], [16, 0.88]]), [s * 119, 0, 18])
    g.finish = 'steel'
    for (const z of [-14, 46]) g.plate(ash, s * 136, 12, z, 5, 11, 11, 2.4)
    g.finish = 'polymer'
    g.plate(soot, s * 137, -26, 26, 11, 38, 52, 5, 0, 0, 3)
  }
  // Raised sensor over the right eye, with its cable and rear counterweight.
  g.plate(soot, 44, 112, -140, 48, 40, 26, 7, -0.55, 0, 4)
  g.plate(slate, 44, 140, -150, 72, 46, 66, 10, -0.16, 0, 6)
  for (const x of [28, 60]) g.span(soot, [x, 143, -172], [x, 149, -200], 32, 35, 12)
  g.finish = 'glass'
  for (const x of [28, 60]) g.span(def ? 0x3d2815 : 0x123039, [x, 149, -200], [x, 149.6, -202.5], 26, 25, 12)
  g.finish = 'rubber'
  g.span(night, [66, 146, -120], [82, 142, -30], 9, 9, 6)
  g.span(night, [82, 142, -30], [62, 122, 100], 9, 9, 6)
  g.finish = 'polymer'
  g.plate(soot, 0, 42, 151, 92, 62, 26, 9, -0.08, 0, 5)
  g.finish = 'paint'
  g.plate(-0.66, 0, 44, 166, 62, 18, 5, 3, -0.08)
  g.finish = 'fabric'
  if (def) g.loft(d.cloth, [0, -112, 84], [[-54, 196, 84], [-28, 206, 98], [2, 208, 104], [22, 190, 92]], 12)
}

export function helmets(g: Forge, def: boolean, skull: number, socket: number) {
  const d = dress(def)
  g.joint = skull
  face(g, d)
  ;[sealed, recon, breacher].forEach((build, role) => {
    g.joint = socket + role
    build(g, d, def)
  })
}
