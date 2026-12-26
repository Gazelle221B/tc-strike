import { Group, Mesh } from 'three/webgpu'
import type { Material } from 'three/webgpu'
import { Forge, sides } from './armoryGeometry'
import type { Point } from './armoryGeometry'
import {
  Smith, bare, box, brass, bronze, char, frost, gunmetal, moulded, olive, parkerized, polymer, reflex, sand, shade,
  shoulder, signal, slate, telescope,
} from './armoryParts'
import type { Pair } from './armoryParts'
import { hands } from './armoryHands'
import { addDetails } from './armoryMarks'

// Grip centre is the shared origin. Negative Z is downrange.
export const reach = [291, 292, 404, 602, 784]
export const support = [0, 48, 216, 307, 354]
const bore = 12

/** A stepped breech body behind a real side opening, with a chambered round just visible. */
function breech(s: Smith, front: number, rear: number, x: number, y: number, d: number) {
  s.coat('steel')
  const step = (rear - front) / 10
  s.lathe(parkerized, [[front + step * 3, d * 0.78], [front + step * 2.7, d * 0.96], [front, d * 0.96]], x, y, 18)
  s.lathe(bare, [[rear, d], [front + step * 4.4, d], [front + step * 4.2, d * 0.86], [front + step * 3.8, d * 0.86]], x, y, 20)
  if (!s.fine) return
  s.rod(brass, [x, y, front + step * 2.4], [x, y, front + step * 4.2], d * 0.5, d * 0.5, 12)
  // Machined relief flutes and extractor claw.
  for (let i = 0; i < 3; i++) {
    const z = front + step * (5.7 + i * 1.35)
    s.lathe(gunmetal, [[z + step * 0.42, d + 0.8], [z, d + 0.8]], x, y, 20)
  }
  s.slab(parkerized, [[front + step * 3.9, y + 2], [front + step * 7, y + 1], [front + step * 7, y + 6], [front + step * 3.9, y + 5]],
    x - d / 2, 3, 0.7)
}

function pistol(g: Forge, action: Forge, fine: boolean) {
  const f = new Smith(g, fine), s = new Smith(action, fine)
  f.grip(char, polymer)
  f.trigger(char, -30)
  // Dust cover, undercut guard and high beavertail read as one moulded contour.
  f.coat('polymer').hull(char, [[-216, 34, -9, -25], [-211, 42, -7, -31], [-118, 43, -7, -33], [-96, 42, -7, -37],
    [-84, 41, -7, -34], [-30, 41, -6, -34], [18, 41, -6, -36], [38, 38, -6, -30], [52, 30, -9, -23], [64, 18, -14, -21]],
  box(0.74, 0.62))
  f.coat('steel')
  // Exposed steel guide line below the reciprocating assembly.
  f.hull(parkerized, [[-208, 39, -4, -8], [40, 39, -4, -8]], box(0.95, 0.5))
  f.coat('polymer')
  for (let i = 0; i < (fine ? 5 : 1); i++) {
    const z = -198 + i * 17
    f.slab(char, [[z - 5, -42], [z + (fine ? 5 : 73), -42], [z + (fine ? 7 : 75), -30], [z - 7, -30]], 0, 31, 1.5)
  }
  f.hull(polymer, [[-207, 23, -31, -38], [-121, 23, -31, -38]], box(0.8, 0.5))
  // Warm nitrided barrel seen through the slide cuts and at the muzzle.
  f.coat('steel').lathe(bronze, [[-88, 27], [-236, 27]], 0, bore, 20)
  f.hull(bare, [[-95, 28, 34, 0], [-92, 32, 37, 0], [-49, 32, 37, 0], [-46, 28, 34, 0]], shoulder(0.62, 0.4, 0.98, -0.95))
  if (fine) {
    f.slab(shade, [[-52, 34], [-46, 34], [-46, 38], [-52, 38]], 2, 7, 0)
    f.hull(parkerized, [[-93.4, 33, 37.4, 28], [-90, 33, 37.4, 28]], shoulder(0.62, 0.2, 0.98, -0.95))
    // Low profile takedown and slide controls.
    f.slab(parkerized, [[-60, -15], [-26, -13], [-10, -15], [-8, -9], [-24, -7], [-56, -8]], -22, 4.6, 1.2)
    f.slab(gunmetal, [[-24, -13.5], [-11, -14.5], [-10, -10], [-22, -8]], -24, 4, 1)
    f.slab(parkerized, [[-96, -19], [-84, -20], [-82, -13], [-94, -12]], -22.2, 3.8, 1)
    for (const side of sides) f.screw(side * 20.9, -20, 14, 5)
    // Relief shelves on the visible left flank.
    f.coat('rubber')
    for (let i = 0; i < 6; i++) f.slab(polymer, [[-76 + i * 7, -29], [-73 + i * 7, -29], [-70 + i * 7, -21], [-73 + i * 7, -21]], -20.8, 1.8, 0.5)
  }

  // Compensator is keyed to the barrel, with two open expansion chambers.
  f.coat('steel')
  f.hull(gunmetal, [[-289, 35, 22, -3], [-285, 41, 23, -6], [-262, 44, 24, -7.5], [-234, 46, 25, -8], [-230, 43, 24, -5]], shoulder(0.9, 0.42, 0.7, -0.35))
  for (const [a, b, w, y] of [[-290, -279, 40, 36], [-267, -258, 43, 37.5], [-242, -230, 46, 39]]) {
    f.hull(gunmetal, [[a, w - 5, y - 2.5, 17], [a + 4, w, y, 17], [b - 1.5, w, y, 17], [b, w - 3, y - 1.5, 17]], shoulder(0.56, -0.05, 1, -0.98))
  }
  if (fine) for (const side of sides) for (const z of [-274, -250]) {
    f.slab(shade, [[z - 6, 3], [z + 2, 3], [z + 7, 17], [z - 1, 17]], side * 21, 3.4, 0)
  }
  f.lathe(char, [[-284, 31], [-291, 31], [-292, 29], [-292, 20], [-272, 18]], 0, bore, 20)

  // Slide: hollow forward shell, a real wraparound port and a broad serrated rear.
  s.coat('paint')
  s.hull(slate, [[-227, 40, 35, -2], [-222, 47, 40, -5], [-211, 47, 40, -5]], shoulder(0.56, 0.28, 0.96, -0.9))
  s.hull(slate, [[-213, 27, 40, 35], [-97, 27, 40, 35]], box(0.94, 0.3))
  for (const side of sides) {
    s.flat(slate, [side * 13.2, 38], [side * 22, 24], [-213, -97], [-213, -97], 4,
      fine ? [[-193, 24], [-160, 26], [-125, 28]] : [], -8, 0.12, 0.86)
    s.flat(slate, [side * 21.7, 24.5], [side * 21.7, -5], [-213, -97], [-213, -97], 3.8)
    if (fine) for (let i = 0; i < 4; i++) {
      const z = -205 + i * 8
      s.slab(parkerized, [[z, -1], [z + 4, -1], [z + 11, 20], [z + 7, 20]], side * 23.6, 1.8, 0.7)
    }
  }
  s.hull(slate, [[-99, 9, 31, -5, 18.8], [-42, 9, 31, -5, 18.8]], box(0.6, 0.86))
  s.hull(slate, [[-99, 5, 15, -5, -21], [-42, 5, 15, -5, -21]], box(0.5, 0.86))
  s.hull(slate, [[-46, 45, 39, -5], [-43.5, 47, 40, -5], [-31, 47, 40, -5], [-30, 43, 39.5, -5], [32, 43, 39.5, -5],
    [33, 47, 40, -5], [44, 47, 40, -5], [50, 41, 36, -2]], shoulder(0.56, 0.28, 0.96, -0.9))
  for (const side of sides) for (let i = 0; i < (fine ? 8 : 3); i++) {
    const z = -30 + i * (fine ? 7.4 : 20)
    s.slab(fine ? parkerized : gunmetal, [[z, -4], [z + 3.6, -4], [z + 11.4, 23], [z + 7.8, 23]], side * 21.8, 3.7, 0.9)
  }
  // Rear plate, striker aperture and drift-adjustable notch face the player.
  s.hull(char, [[48, 31, 29, 2], [51.2, 31, 29, 2], [52.4, 28, 27.5, 3.5]], box(0.72, 0.72))
  s.lathe(parkerized, [[51, 13], [53, 13], [53.8, 11.5], [53.8, 8], [52.6, 7]], 0, 16, 20)
  s.coat('light').lathe(signal, [[52, 4], [53.4, 4], [53.8, 3]], 0, 16, 12)
  s.coat('steel')
  s.hull(char, [[12, 28, 42, 39], [15, 38, 44, 39], [39, 38, 45, 39], [41, 35, 44, 39]], box(0.86, 0.3))
  for (const side of sides) {
    s.slab(char, [[17, 43], [41, 43], [41, 53.5], [33, 54.5], [27, 52]], side * 11.6, 14, 1.4)
    s.coat('light').lathe(frost, [[40.5, 3.2], [41.5, 3.2], [41.8, 2.4]], side * 11.4, 49, 12)
    s.coat('steel')
  }
  s.slab(char, [[-207, 39], [-186, 39], [-188, 52], [-198, 52]], 0, 7.4, 1.1)
  s.coat('light').lathe(signal, [[-190, 4.4], [-186.4, 4.4]], 0, 48.6, 12)
  if (!fine) return
  // Drilled plate fasteners sit below the sight line.
  s.coat('steel')
  for (const z of [-22, 2]) {
    g.finish = 'steel'
    s.rod(shade, [0, 38, z], [0, 39.9, z], 7.4, 7.4, 14)
    s.rod(parkerized, [0, 38, z], [0, 40.2, z], 5.6, 5, 14)
    s.rod(shade, [0, 38, z], [0, 40.4, z], 2.7, 2.7, 6)
  }
  action.label('P-9', [-23.75, 9, -150], 30, 14, 'left')
  g.label('9 MM', [-4, 37.6, -70], 22, 7, 'top', 'black')
}

function halcyon(g: Forge, fine: boolean, action: Forge) {
  const s = new Smith(g, fine)
  s.grip(char, polymer)
  s.trigger(char, -31)
  // Dark structural lower. Separate shell plates leave deep shut lines over it.
  s.coat('polymer').hull(shade, [[-188, 48, 10, -34], [-180, 57, 11, -50], [-104, 57, 11, -50], [-94, 50, 11, -40],
    [-84, 45, 11, -31], [18, 45, 11, -31], [48, 44, 11, -20], [62, 38, 4, -12]], box(0.8, 0.86))
  s.hull(char, [[-191, 56, -42, -52], [-187, 63, -44, -58], [-100, 63, -44, -58], [-95, 57, -40, -52]], box(0.82, 0.5))
  s.coat('paint')
  for (const side of sides) {
    s.slab(sand, [[-190, 4.5], [-190, -18], [-172, -42], [-107, -42], [-91, -18], [-91, 4.5]], side * 30, 9, 2.2)
    s.slab(sand, [[-85, 4.5], [-85, -21], [-75, -29], [-6, -29], [20, -25], [47, -10], [52, 4.5]], side * 27.5, 13, 2.4)
    if (!fine) continue
    s.screw(side * 34.1, -4, 40, 6.5)
    s.screw(side * 34.6, -3, -181, 6.5)
    // Raised magwell bracing follows the leading contour.
    s.coat('paint').slab(sand, [[-166, -37], [-159, -37], [-139, -4], [-146, -4]], side * 34.6, 2.4, 0.9)
    s.slab(sand, [[-151, -37], [-144, -37], [-124, -4], [-131, -4]], side * 34.6, 2.4, 0.9)
  }
  if (fine) {
    // Rotary selector, captive bolt catch and magazine control.
    s.coat('steel')
    s.rod(shade, [-33, -14, 8], [-34.3, -14, 8], 19, 19, 20)
    s.rod(gunmetal, [-33, -14, 8], [-37, -14, 8], 14, 13, 18)
    s.slab(parkerized, [[-15, -14], [8, -19], [13, -14], [8, -9], [-13, -10]], -38, 4, 1.2)
    s.slab(shade, [[-83, -3], [-66, -3], [-62, -20], [-77, -20]], -34, 1.8, 0)
    s.slab(gunmetal, [[-81, -1], [-68, -1], [-65, -17], [-75, -17]], -36, 4.5, 1.4)
    for (let i = 0; i < 3; i++) s.slab(shade, [[-76, -6 - i * 4], [-68, -6 - i * 4], [-68, -4.6 - i * 4], [-76, -4.6 - i * 4]], -38.2, 0.8, 0)
    g.label('HC-3', [-34.35, -9, -40], 34, 11, 'left', 'black')
    g.label('SAFE', [-34.35, -1.2, 8], 14, 4.4, 'left', 'black')
    g.label('FIRE', [-34.35, -21.5, -16], 15, 5, 'left', 'amber')
  }

  // Upper: forged front and rear shells around a cut port, not a dark decal.
  const upper = shoulder(0.48, -0.22, 0.98, -0.96)
  s.coat('paint')
  s.hull(char, [[-208, 60, 42, 9], [-204, 65, 44, 8], [-122, 65, 44, 8], [-117, 62, 43, 9]], upper)
  s.hull(char, [[-39, 62, 43, 9], [-34, 65, 44, 8], [36, 65, 44, 8], [50, 58, 42, 8], [57, 50, 37, 5]], upper)
  s.hull(char, [[-122, 41, 44, 8, 12], [-34, 41, 44, 8, 12]],
    [[-1, -1], [1, -0.96], [1, -0.22], [0.52, 0.76], [0.2, 1], [-1, 1]])
  s.slab(gunmetal, [[-120, 8], [-36, 8], [-36, 15], [-41, 17], [-115, 17], [-120, 15]], -29.5, 6, 1.4)
  s.flat(char, [-15.5, 43], [-22, 36], [-121, -35], [-117, -39], 3.4)
  breech(new Smith(action, fine), -119, -37, -14, 26, 25)
  // Brass deflector stands proud of the rear port shoulder.
  s.hull(gunmetal, [[-39, 8, 26, 12, -31], [-36, 13, 27, 10, -32], [-24, 11, 25, 10, -31], [-8, 4, 20, 11, -30]], box(0.55, 0.62))
  if (fine) {
    // Forward charging slot and folded paddle.
    s.slab(shade, [[-196, 19], [-133, 19], [-131, 23], [-133, 27], [-196, 27], [-198, 23]], -31.5, 2.6, 0)
    s.screw(-32.6, 14, 34, 5)
    // A single clipped shoulder rib leads into the rear cap.
    s.slab(gunmetal, [[-14, 20.5], [32, 20.5], [38, 23.5], [32, 26.5], [-14, 26.5], [-20, 23.5]], -32.4, 2.4, 0.9)
  }
  // Rear cap and charging latch create a deliberate, layered player-facing finish.
  s.hull(gunmetal, [[52, 44, 33, 1], [60, 44, 33, 1], [64, 37, 30, 3]], box(0.62, 0.66))
  s.hull(parkerized, [[46, 30, 46, 39], [52, 46, 47, 38], [60, 48, 46, 38], [64, 42, 44.5, 39]], box(0.86, 0.35))
  if (fine) for (const side of sides) for (let i = 0; i < 3; i++) {
    s.slab(shade, [[52 + i * 3.2, 45], [53.4 + i * 3.2, 45], [53.4 + i * 3.2, 47.2], [52 + i * 3.2, 47.2]], side * 18, 9, 0)
  }
  s.rail(44, -205, 44)

  // Free-floating handguard: six individual flats, open slots and visible warm heat shield.
  const nose = -468, back = -211
  s.coat('steel').lathe(shade, [[-206, 47], [-464, 45]], 0, bore, 16)
  if (fine) for (let i = 0; i < 8; i++) s.lathe(bronze, [[-232 - i * 28, 48], [-236 - i * 28, 48]], 0, bore, 16)
  s.coat('polymer')
  s.hull(char, [[nose + 4, 38, 44, 39], [back, 38, 44, 39]], box(0.9, 0.2))
  for (const side of sides) {
    const at = (x: number, y: number): Pair => [side * x, y]
    s.coat('polymer')
    s.flat(char, at(18, 42), at(31.5, 26), [nose + 2, back], [nose + 6, back], 4.4,
      fine ? [[-440, 32], [-398, 32], [-356, 32], [-314, 32], [-272, 32], [-233, 24]] : [], -7, 0.2, 0.82)
    s.coat('paint')
    s.flat(sand, at(32, 26.5), at(32, -6), [nose + 6, back + 2], [nose + 30, back + 2], 5.4,
      fine ? [[-404, 44], [-346, 44], [-288, 44]] : [[-346, 150]], -10, 0.3, 0.7)
    s.coat('polymer')
    s.flat(char, at(32, -6), at(17, -27), [nose + 8, back], [nose + 14, back], 4.6)
    if (!fine) continue
    // Service marks are inlaid beside the slots, not across them.
    s.coat('paint')
    for (let i = 0; i < 2; i++) {
      s.slab(signal, [[-240 + i * 10, 2], [-235 + i * 10, 2], [-229 + i * 10, 17], [-234 + i * 10, 17]], side * 34.6, 0.8, 0)
    }
    s.screw(side * 34.8, 20, -221, 5)
    s.screw(side * 34.8, -1, -221, 5)
    s.screw(side * 34.8, 20, -452, 5)
  }
  s.coat('polymer').hull(char, [[nose + 8, 37, -25, -31], [back, 37, -25, -31]], box(0.8, 0.4))
  s.hull(char, [[back - 5, 67, 45, -30], [back - 2, 70, 46, -32], [back + 5, 70, 46, -32], [back + 8, 65, 44, -30]], shoulder(0.48, 0.15, 0.56, -0.4))
  s.hull(gunmetal, [[nose - 6, 56, 41, -24], [nose - 2, 66, 45, -30], [nose + 8, 66, 45, -30]], shoulder(0.48, 0.42, 0.56, -0.4))
  s.rail(44, nose + 6, -218)
  if (fine) g.label('HALCYON', [-34.85, 21.4, -262], 48, 7, 'left', 'black')

  // Low gas block, stepped barrel and open three-chamber brake.
  s.coat('steel')
  s.lathe(gunmetal, [[-464, 31], [-482, 31], [-486, 25], [-530, 25]], 0, bore, 20)
  s.hull(char, [[-508, 25, 33, -4], [-505, 31, 36, -6], [-488, 31, 36, -6], [-485, 25, 33, -4]], shoulder(0.5, -0.1, 0.6, -0.5))
  s.lathe(parkerized, [[-512, 28], [-516, 34], [-530, 36], [-534, 32]], 0, bore, 20)
  s.lathe(shade, [[-530, 19], [-590, 19]], 0, bore, 12)
  const oct = box(0.52, 0.52)
  for (const z of [-541, -560, -579]) {
    s.hull(gunmetal, [[z - 4, 42, 33, -9], [z - 2.5, 45, 34.5, -10.5], [z + 2.5, 45, 34.5, -10.5], [z + 5, 38, 31, -7]], oct)
  }
  for (const y of [32, -8]) s.hull(gunmetal, [[-596, 21, y + 2.5, y - 2.5], [-528, 21, y + 2.5, y - 2.5]], box(0.8, 0.5))
  s.lathe(gunmetal, [[-586, 38], [-590, 45], [-598, 45], [-602, 40], [-602, 23], [-590, 20]], 0, bore, 20)

  // Folded iron sights nest in the rail and keep the silhouette clean.
  s.hull(char, [[-459, 25, 57, 52], [-456, 30, 61, 52], [-434, 30, 61, 52], [-429, 22, 56, 52]], box(0.7, 0.6))
  reflex(s, -76, 57)
  braced(s)
}

/** Carbine stock retains two genuine windows between its beam, brace and butt. */
function braced(s: Smith) {
  const { fine } = s
  s.coat('steel')
  s.lathe(gunmetal, [[60, 32], [64, 44], [73, 44], [77, 36], [132, 34]], 0, 10, 20)
  if (fine) for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3 + 0.4
    s.g.plate(shade, 21.4 * Math.cos(a), 10 + 21.4 * Math.sin(a), 68.5, 6, 2.4, 6, 0, 0, a)
  }
  s.coat('paint')
  s.hull(sand, [[92, 40, 27, -9], [100, 47, 31, -12], [140, 47, 31, -10], [204, 44, 31, -8], [218, 40, 29, -10]], shoulder(0.55, 0.2, 0.75, -0.3))
  s.band(sand, [[100, -10], [120, -22], [218, -70]], 'side', 0, 30, 14, false, 2.2)
  s.slab(sand, [[205, 28], [222, 28], [228, -80], [212, -76]], 0, 40, 2.4)
  s.coat('rubber')
  s.hull(polymer, [[108, 34, 36, 27], [116, 42, 40, 25], [196, 42, 39, 25], [206, 34, 35, 26]], moulded(0.6, fine ? 14 : 8))
  s.slab(shade, [[222, 32], [238, 27], [245, -26], [241, -84], [228, -86]], 0, 45, 4)
  if (!fine) return
  for (let i = 0; i < 7; i++) s.slab(polymer, [[238, 14 - i * 14], [245, 12 - i * 14], [245, 7 - i * 14], [238, 9 - i * 14]], 0, 36, 1)
  for (const side of sides) {
    s.coat('paint').slab(shade, [[146, 0], [190, 0], [196, 9], [152, 9]], side * 22.4, 2.4, 0)
    s.coat('steel')
    s.rod(shade, [side * 20, 3, 124], [side * 24, 3, 124], 13, 13, 16)
    s.rod(parkerized, [side * 20, 3, 124], [side * 24.5, 3, 124], 10, 9, 16)
    s.rod(shade, [side * 21, 3, 124], [side * 24.8, 3, 124], 6, 6, 14)
  }
}

function vesper(g: Forge, fine: boolean, action: Forge) {
  const s = new Smith(g, fine)
  s.grip(char, polymer)
  s.trigger(char, -30)
  // One continuous rounded shell sweeps into the foregrip, unlike the carbine's split receivers.
  const shell = moulded(0.42, fine ? 20 : 10)
  s.coat('polymer').hull(polymer, [[-196, 58, 14, -34], [-188, 61, 14, -43], [-166, 61, 14, -48], [-112, 61, 14, -48],
    [-97, 59, 14, -39], [-80, 57, 14, -31], [18, 57, 14, -31], [46, 54, 13, -21], [61, 46, 10, -9]], shell)
  s.hull(char, [[-180, 54, -44, -51], [-176, 61, -45, -56], [-104, 61, -45, -56], [-99, 54, -42, -51]], box(0.8, 0.5))
  // Low top cover with a raked, open left port.
  const cover = shoulder(0.5, -0.32, 0.96, -0.94)
  s.coat('paint')
  s.hull(gunmetal, [[-196, 58, 38, 13], [-191, 62, 41, 12], [-108, 62, 41, 12], [-103, 59, 40, 13]], cover)
  s.hull(gunmetal, [[-39, 59, 40, 13], [-34, 62, 41, 12], [34, 62, 41, 12], [52, 54, 37, 10], [60, 46, 31, 8]], cover)
  s.hull(gunmetal, [[-108, 38, 41, 12, 12], [-34, 38, 41, 12, 12]], [[-1, -1], [1, -0.94], [1, -0.32], [0.55, 0.76], [0.2, 1], [-1, 1]])
  s.flat(gunmetal, [-14.5, 40], [-19, 35.5], [-107, -35], [-103, -39], 3)
  breech(new Smith(action, fine), -106, -37, -13, 25, 21)
  s.slab(bronze, [[-105, 12], [-37, 12], [-42, 17], [-100, 17]], -28, 4, 1.1)
  // Bronze flank inlays have clipped ends and fine shut lines all round.
  for (const side of sides) {
    s.coat('rubber').slab(shade, [[-76, 10], [-72, -22], [8, -22], [40, -11], [45, 10]], side * 27.4, 5, 0)
    s.coat('paint').slab(olive, [[-73, 7.5], [-69.5, -19.5], [7, -19.5], [37.5, -9], [42, 7.5]], side * 28.8, 5, 1.6)
    if (!fine) continue
    s.screw(side * 31.4, -1, 32, 5.5)
    s.coat('polymer')
    for (let i = 0; i < 5; i++) {
      const z = -169 + i * 12
      s.slab(char, [[z, -38], [z + 5, -38], [z + 13, -10], [z + 8, -10]], side * 30.4, 2.4, 0.9)
    }
  }
  if (fine) {
    s.coat('steel')
    s.rod(shade, [-31, -9, 7], [-31.8, -9, 7], 17, 17, 18)
    s.rod(parkerized, [-31, -9, 7], [-35, -9, 7], 12, 11, 18)
    s.slab(gunmetal, [[-12, -8.5], [7, -13], [12, -9], [7, -5], [-10, -5]], -36, 3.6, 1.1)
    // Forward charging handle runs in its own recessed channel.
    s.slab(shade, [[-188, 18], [-122, 18], [-120, 21.5], [-122, 25], [-188, 25], [-190, 21.5]], -30, 2.6, 0)
    g.label('VS-2', [-31.5, -6, -48], 31, 10, 'left', 'white')
    g.label('SAFE', [-31.5, 3.2, 7], 14, 4.6, 'left', 'white')
    for (const z of [-22, -8, 6]) s.coat('steel').slab(shade, [[z, 29], [z + 5, 29], [z + 9, 35], [z + 4, 35]], -26, 3.2, 0)
  }
  s.rail(41, -190, 42)

  // Rounded front shroud wraps an oval integral suppressor.
  s.coat('steel').lathe(bronze, [[-190, 39], [-296, 39]], 0, bore, 20)
  s.coat('polymer')
  s.hull(polymer, [[-294, 36, 40, 35], [-195, 36, 40, 35]], box(0.9, 0.2))
  for (const side of sides) {
    const at = (x: number, y: number): Pair => [side * x, y]
    s.flat(polymer, at(17, 38.5), at(29, 25), [-294, -194], [-292, -194], 4.2,
      fine ? [[-272, 24], [-240, 24], [-211, 18]] : [], -9, 0.16, 0.84)
    s.flat(polymer, at(29, 25.5), at(29, -4), [-292, -194], [-280, -194], 4.8,
      fine ? [[-266, 27], [-227, 27]] : [], -17, 0.22, 0.8)
    s.flat(polymer, at(29, -3.5), at(15, -25), [-280, -194], [-268, -194], 4.6)
  }
  s.hull(polymer, [[-268, 32, -23, -29], [-194, 32, -23, -29]], box(0.7, 0.5))
  s.hull(gunmetal, [[-300, 50, 35, -11], [-296, 60, 40, -16], [-289, 62, 41, -17], [-284, 58, 39, -15]], shoulder(0.52, 0.3, 0.6, -0.35))
  s.coat('steel').lathe(parkerized, [[-296, 38], [-308, 38]], 0, bore, 18)
  // Lobed can: twin side flats and fine annular breaks keep it distinct from a plain tube.
  s.coat('paint')
  const can = moulded(0.72, fine ? 24 : 10)
  s.hull(char, [[-400, 44, 34, -10], [-397, 48, 36, -12], [-309, 48, 36, -12], [-304, 43, 33, -9]], can)
  s.hull(gunmetal, [[-322, 50, 37, -13], [-313, 50, 37, -13]], can)
  if (fine) {
    for (let i = 0; i < 4; i++) s.hull(shade, [[-341 - i * 13, 48.5, 36.3, -12.3], [-338.8 - i * 13, 48.5, 36.3, -12.3]], can)
    for (const side of sides) s.hull(gunmetal, [[-392, 5, 18, 6, side * 23.4], [-328, 5, 18, 6, side * 23.4]], box(0.4, 0.5))
  }
  s.lathe(gunmetal, [[-398, 38], [-402, 38], [-404, 35], [-404, 18], [-388, 16]], 0, bore, 20)
  // Tapered, slightly canted foregrip meets the front shell.
  s.coat('polymer').g.loft(char, [0, 0, 0], [[-126, 36, 42, 0, -227], [-122, 41, 47, 0, -226], [-102, 39, 44, 0, -223],
    [-76, 38, 43, 0, -220], [-51, 41, 49, 0, -218], [-29, 45, 62, 0, -217], [-22, 43, 64, 0, -217]], fine ? 18 : 8)
  if (fine) {
    s.coat('rubber')
    for (let i = 0; i < 4; i++) s.g.loft(shade, [0, -112 + i * 12, -224 + i * 1.7], [[0, 41, 46], [1.2, 43, 48], [4, 43, 48], [5.2, 41, 46]], 18)
  }

  // Compact protected irons.
  s.coat('steel')
  s.hull(char, [[4, 28, 53, 50], [8, 38, 55, 48], [34, 38, 55, 48], [38, 30, 53, 50]], box(0.8, 0.5))
  for (const side of sides) {
    s.slab(char, [[10, 53], [36, 53], [36, 68], [29, 72], [22, 70]], side * 14.4, 7, 1.3)
    s.band(char, [[side * 14, 53], [side * 15, 66], [side * 9, 74]], 'front', -278, 13, 4, false, 1)
    s.coat('light').lathe(frost, [[35.6, 3.2], [36.6, 3.2], [36.9, 2.4]], side * 14.4, 64, 12)
    s.coat('steel')
  }
  s.lathe(gunmetal, [[18, 17], [30, 17], [31.5, 15.5], [31.5, 10], [23, 8]], 0, 64, 20)
  s.hull(char, [[-291, 25, 51, 38], [-287, 34, 55, 38], [-267, 34, 55, 38], [-260, 26, 50, 38]], box(0.8, 0.5))
  s.slab(char, [[-284, 54], [-270, 54], [-273, 69], [-279, 69]], 0, 5, 0.8)
  s.coat('light').lathe(signal, [[-275, 3.8], [-271.7, 3.8]], 0, 66, 10)

  // Twin-rail stock leaves clear air behind the receiver.
  s.coat('steel')
  s.hull(char, [[55, 48, 31, 0], [60, 55, 34, -4], [71, 55, 34, -4], [76, 48, 31, 0]], box(0.66, 0.6))
  s.hull(gunmetal, [[74, 27, 27, 5], [77.5, 25, 26, 6]], box(0.7, 0.7))
  for (const side of sides) {
    s.rod(parkerized, [side * 20, 18, 70], [side * 20, 18, 207], 9.5, 9.5, 14)
    if (fine) for (const z of [110, 130, 150]) s.rod(shade, [side * 20, 18, z], [side * 20, 18, z + 3], 9.8, 9.8, 14)
    if (fine) s.screw(side * 27.6, 14, 66, 7)
    s.slab(char, [[200, 27], [218, 26], [223, -62], [209, -62], [201, 4]], side * 18, 9, 1.8)
  }
  s.hull(char, [[198, 40, 29, 12], [202, 46, 31, 10], [214, 46, 31, 10], [218, 42, 28, 11]], moulded(0.5, fine ? 16 : 8))
  s.hull(char, [[205, 40, -46, -65], [210, 45, -44, -68], [222, 44, -44, -68]], box(0.7, 0.6))
  s.coat('rubber').slab(shade, [[218, 32], [227, 29], [232, -25], [229, -70], [221, -72]], 0, 47, 3)
}

function longbow(g: Forge, fine: boolean, action: Forge) {
  const s = new Smith(g, fine)
  s.grip(char, polymer)
  s.trigger(char, -31)
  // Exposed round action sits in a separate angular chassis.
  s.coat('paint').hull(olive, [[-200, 49, -2, -29], [-191, 59, 0, -39], [-100, 59, 0, -39], [-88, 55, 0, -30],
    [22, 55, 0, -30], [48, 53, 0, -23], [66, 44, -2, -18]], box(0.72, 0.58))
  s.coat('polymer').hull(char, [[-188, 54, -35, -43], [-184, 61, -36, -49], [-94, 61, -36, -49], [-89, 54, -33, -43]], box(0.8, 0.5))
  s.coat('paint')
  s.lathe(gunmetal, [[-120, 53], [-124, 56], [-201, 56], [-208, 51]], 0, 14, 28)
  s.lathe(gunmetal, [[45, 51], [40, 56], [-32, 56], [-36, 53]], 0, 14, 28)
  s.hull(gunmetal, [[-126, 31, 38, -8, 12], [-30, 31, 38, -8, 12]], [[-1, -1], [0.7, -0.9], [1, -0.2], [0.8, 0.55], [0.1, 1], [-1, 1]])
  s.slab(gunmetal, [[-124, -7], [-34, -7], [-34, 5], [-39, 8], [-119, 8], [-124, 5]], -25.5, 6, 1.4)
  // Polished helical bolt can be seen from above and from the player's left.
  const shuttle = new Smith(action, fine)
  shuttle.coat('steel').lathe(bare, [[-30, 28], [-92, 28], [-94, 23], [-104, 23]], -9, 17, 22)
  if (fine) {
    for (let i = 0; i < 5; i++) {
      const at = (z: number, a: number): Point => [-9 + 14 * Math.cos(a), 17 + 14 * Math.sin(a), z]
      const a = 1.1 + i * 0.7
      shuttle.rod(gunmetal, at(-88, a), at(-34, a + 0.65), 3.4, 3.4, 6)
    }
    s.rod(brass, [-9, 17, -120], [-9, 17, -104], 11, 11, 14)
    s.lathe(parkerized, [[-119, 22], [-125, 22]], -9, 17, 18)
  }
  // Scope bridge spans the port with clear space underneath.
  s.coat('paint')
  s.hull(char, [[-205, 26, 45, 35], [-201, 30, 46, 33], [-129, 30, 46, 33], [-122, 26, 45, 38]], box(0.86, 0.6))
  s.hull(char, [[-34, 26, 45, 38], [-28, 30, 46, 33], [36, 30, 46, 33], [42, 24, 44, 36]], box(0.86, 0.6))
  s.hull(char, [[-130, 28, 46, 41], [-28, 28, 46, 41]], box(0.86, 0.5))
  s.rail(44, -204, 40)
  // Bolt shroud and cocking marker are visible below the ocular.
  // Rear section is exposed as the shroud moves back. Keep it connected through the full stroke.
  shuttle.coat('steel').lathe(bare, [[-38, 32], [-30, 34], [32, 34], [38, 36]], 0, 14, fine ? 24 : 10)
  if (fine) {
    for (const z of [-22, 15, 20, 27]) shuttle.lathe(parkerized, [[z, 34.4], [z + 1.6, 34.4]], 0, 14, 24)
  }
  shuttle.lathe(char, [[38, 50], [44, 52], [58, 49], [72, 37], [75, 33], [75, 21], [70, 19]], 0, 14, 28)
  shuttle.coat('paint').lathe(signal, [[69, 12], [73, 12], [73.8, 10.6]], 0, 14, 18)
  if (fine) {
    shuttle.coat('steel').lathe(parkerized, [[46, 53], [47, 53.4], [50, 53], [51, 52]], 0, 14, 28)
    shuttle.coat('steel').lathe(shade, [[73, 5], [74.2, 5]], 0, 14, 12)
  }
  shuttle.coat('steel')
  shuttle.rod(parkerized, [22, 4, 26], [54, -8, 31], 10, 9, 14)
  shuttle.rod(gunmetal, [52, -7, 31], [72, -20, 37], 9, 11, 14)
  action.loft(char, [76, -23, 38], [[-11, 8, 8], [-8, 18, 18], [0, 23, 23], [8, 18, 18], [11, 8, 8]], fine ? 16 : 8)
  if (fine) {
    shuttle.rod(bronze, [60, -12, 33], [63, -14, 34], 12.4, 12.4, 14)
    for (let i = -1; i <= 1; i++) {
      const y = -23 + i * 4
      shuttle.rod(gunmetal, [76, y - 0.8, 38], [76, y + 0.8, 38], 23.8 - Math.abs(i) * 1.5, 23.8 - Math.abs(i) * 1.5, 16)
    }
  }
  for (const side of sides) {
    // Broad facets carry most of the finish; cuts and controls stay narrow.
    s.coat('paint').slab(olive, [[-190, -4], [-184, -30], [-105, -30], [-93, -13], [-90, -4]], side * 30, 4.6, 1.4)
    s.slab(olive, [[-80, -4], [-77, -25], [16, -25], [45, -16], [50, -4]], side * 28, 5, 1.5)
    if (!fine) continue
    s.screw(side * 30.4, -13, 34, 6.5)
    s.screw(side * 32.2, -13, -177, 6.5)
    s.coat('steel').slab(gunmetal, [[-82, -8], [-71, -8], [-65, -25], [-74, -29], [-82, -23]], side * 31, 4, 1.2)
  }
  if (fine) {
    s.coat('steel')
    s.rod(shade, [-30.4, -13, 12], [-31.3, -13, 12], 17, 17, 18)
    s.rod(parkerized, [-30.4, -13, 12], [-34.4, -13, 12], 12, 11, 18)
    s.slab(gunmetal, [[-6, -14], [12, -17], [16, -13], [12, -9], [-5, -11]], -35.5, 3.4, 1)
    g.label('LB-4', [-30.75, -13, -38], 34, 11, 'left', 'white')
    g.label('.338', [-28.8, 2.6, -78], 18, 5, 'left', 'white')
  }

  // Slim, elongated fore-end with an open bridge beneath the barrel crown.
  const nose = -516, back = -205
  if (fine) s.coat('steel').lathe(shade, [[-200, 45], [nose, 41]], 0, bore, 18)
  s.hull(char, [[nose + 34, 34, 43, 38], [back, 34, 43, 38]], box(0.86, 0.3))
  for (const side of sides) {
    const at = (x: number, y: number): Pair => [side * x, y]
    s.coat('polymer')
    s.flat(char, at(16.5, 41.5), at(30, 23), [nose + 34, back], [nose + 12, back], 4.4,
      fine ? [[-450, 48], [-388, 48], [-326, 48], [-264, 48]] : [], 16, 0.18, 0.82)
    s.coat('paint')
    s.flat(olive, at(30.5, 23.5), at(30.5, -7), [nose + 12, back], [nose, back], 5.2,
      fine ? [[-470, 32], [-424, 32]] : [], 12, 0.28, 0.72)
    s.flat(olive, at(30.5, -6.5), at(16, -27), [nose, back], [nose + 5, back], 5)
    if (!fine) continue
    s.screw(side * 33.2, 16, -216, 5.5)
    s.screw(side * 33.2, 0, -216, 5.5)
  }
  s.coat('paint').hull(olive, [[nose + 5, 35, -25, -31], [back, 35, -25, -31]], box(0.76, 0.4))
  s.coat('polymer')
  s.hull(char, [[nose - 6, 48, 31, -22], [nose - 2, 61, 37, -29], [nose + 11, 64, 40, -30], [nose + 15, 60, 38, -28]], shoulder(0.5, 0.25, 0.55, -0.35))
  s.hull(char, [[back - 6, 61, 43, -30], [back - 2, 66, 45, -32], [back + 5, 66, 45, -32], [back + 9, 60, 43, -30]], shoulder(0.48, 0.2, 0.55, -0.35))
  s.rail(43, nose + 42, -410)

  // Fluted barrel stays visible between fore-end and heavy brake.
  s.coat('steel')
  s.lathe(gunmetal, [[-510, 34], [-534, 34], [-541, 27], [-686, 26]], 0, bore, 20)
  for (let i = 0; i < (fine ? 7 : 0); i++) {
    const a = i * Math.PI * 2 / 7 + Math.PI / 2
    const p = (z: number): Point => [12.6 * Math.cos(a), bore + 12.6 * Math.sin(a), z]
    s.rod(parkerized, p(-672), p(-552), 7, 7, 8)
  }
  s.lathe(char, [[-668, 32], [-672, 38], [-692, 40], [-696, 36]], 0, bore, 24)
  if (fine) s.lathe(bronze, [[-677, 39.2], [-680, 39.6]], 0, bore, 24)
  // Four plates form a broad brake with swept, through-cut exhausts.
  if (fine) s.lathe(shade, [[-690, 22], [-770, 22]], 0, bore, 14)
  s.coat('paint')
  for (const y of [33, -9]) s.hull(gunmetal, [[-776, 35, y + 2.4, y - 2.4], [-697, 35, y + 2.4, y - 2.4]], box(0.9, 0.5))
  for (const side of sides) {
    const at = (x: number, y: number): Pair => [side * x, y]
    s.flat(gunmetal, at(17, 34), at(28, 24), [-777, -697], [-777, -697], 4.4)
    s.flat(gunmetal, at(28, 24), at(28, 0), [-777, -697], [-777, -697], 4.8,
      fine ? [[-760, 15], [-737, 15], [-714, 15]] : [], 13, 0.12, 0.88)
    s.flat(gunmetal, at(28, 0), at(17, -10), [-777, -697], [-777, -697], 4.4)
  }
  const crown = box(0.6, 0.55)
  s.hull(char, [[-781, 50, 32, -8], [-777, 60, 37, -13], [-770, 60, 37, -13], [-767, 57, 35.5, -11.5]], crown)
  s.hull(char, [[-704, 57, 35.5, -11.5], [-701, 60, 37, -13], [-695, 60, 37, -13], [-689, 45, 30, -6]], crown)
  if (fine) for (const z of [-748.5, -725.5]) s.hull(char, [[z - 2, 51, 33, -9], [z + 2, 51, 33, -9]], crown)
  s.coat('steel')
  s.lathe(char, [[-772, 40], [-780, 40], [-784, 36], [-784, 24], [-768, 20]], 0, bore, 20)
  // Folded support legs reinforce the long silhouette without entering the hand volume.
  s.hull(gunmetal, [[-514, 27, -24, -39], [-509, 35, -24, -42], [-486, 35, -24, -42], [-481, 27, -24, -39]], box(0.7, 0.6))
  for (const side of sides) {
    s.rod(char, [side * 15, -34, -498], [side * 19, -35, -588], 11, 10, 14)
    s.rod(parkerized, [side * 19, -35, -586], [side * 21, -36, -634], 7.5, 7.5, 12)
    s.coat('rubber').rod(shade, [side * 21, -36, -630], [side * 22, -36, -650], 10, 12, 12)
    s.coat('steel')
  }

  // Adjustable stock: separate cheek rest, spine, lower hook and spaced butt pad.
  s.coat('paint')
  s.hull(olive, [[58, 42, -1, -20], [74, 48, 0, -27], [105, 45, 0, -27], [205, 43, 2, -26], [218, 38, 0, -23]], box(0.7, 0.55))
  s.band(olive, [[104, -23], [126, -39], [216, -73]], 'side', 0, 28, 13, false, 2)
  s.slab(olive, [[202, 1], [218, 1], [222, -82], [207, -76]], 0, 39, 2.2)
  s.coat('steel')
  for (const z of [122, 180]) s.rod(parkerized, [0, -2, z], [0, 23, z], 10, 10, 14)
  s.coat('rubber').hull(char, [[92, 32, 28, 16], [101, 43, 32, 13], [196, 43, 32, 13], [206, 34, 28, 16]], moulded(0.62, fine ? 16 : 8))
  s.slab(shade, [[225, 8], [239, 4], [246, -34], [242, -87], [230, -89]], 0, 44, 4)
  s.coat('steel').slab(gunmetal, [[216, 2], [227, 5], [231, -84], [221, -80]], 0, 25, 1)
  if (fine) {
    s.lathe(gunmetal, [[143, 16], [145, 20], [157, 20], [159, 16]], -20, -8, 20)
    for (const side of sides) s.screw(side * 21.8, -9, 192, 7)
  }
  telescope(s)
}

function magazine(g: Forge, id: number, fine: boolean) {
  const s = new Smith(g, fine)
  const rim = box(0.68, 0.8)
  if (id === 1) {
    s.coat('steel').g.loft(parkerized, [0, 0, 0], [[-150, 31, 45, 0, 27], [-66, 31, 45, 0, 9.5]], 8, undefined, rim)
    s.coat('polymer').g.loft(char, [0, 0, 0], [[-163, 43, 62, 0, 30], [-160, 49, 71, 0, 29], [-151, 49, 73, 0, 28], [-148, 45, 68, 0, 27]], 8, undefined, rim)
    if (fine) s.coat('paint').g.loft(bronze, [0, 0, 0], [[-155, 49.8, 74, 0, 28.6], [-153.5, 49.8, 74, 0, 28.4]], 8, undefined, rim)
    return
  }
  const length = id === 4 ? 85 : 156
  const depth = id === 2 ? 46 : 71
  const width = id === 2 ? 38 : 47
  const lean = id === 2 ? 13 : id === 4 ? -12 : -38
  const at = (t: number) => -137 + lean * t ** 1.45
  const curve = (w: number, d: number, from = 0, to = 1, offset = 0) => {
    const count = id === 3 && fine ? 7 : 4
    return Array.from({ length: count }, (_, i): [number, number, number, number, number] => {
      const t = to - (to - from) * i / (count - 1)
      return [-23 - length * t, w, d, 0, at(t) + offset]
    })
  }
  s.coat(id === 3 ? 'polymer' : 'steel').g.loft(id === 3 ? polymer : gunmetal, [0, 0, 0], curve(width, depth), 8, undefined, rim)
  // Pressed longitudinal stiffeners echo the body curvature.
  for (const offset of id === 2 ? [-15] : [-24, 24]) {
    g.loft(id === 3 ? char : parkerized, [0, 0, 0], curve(width + 3.4, 6, 0.18, 0.88, offset), 8, undefined, rim)
  }
  if (fine) {
    // Recessed witness window with loaded cartridges behind smoked bars.
    s.coat('glass').g.loft(shade, [0, 0, 0], curve(width + 0.8, id === 2 ? 14 : 20, 0.3, 0.84, 3), 8, undefined, rim)
    s.coat('steel')
    const rounds = id === 4 ? 4 : 8
    for (let i = 0; i < rounds; i++) {
      const t = 0.34 + 0.46 * i / (rounds - 1)
      const y = -23 - length * t, z = at(t) + 3
      s.rod(brass, [-width / 2 - 1.2, y, z - (id === 2 ? 5 : 8)], [-width / 2 - 1.2, y, z + (id === 2 ? 5 : 8)], id === 4 ? 5 : 4, id === 4 ? 5 : 4, 8)
    }
  }
  const y = -23 - length, z = at(1)
  s.coat('polymer').g.loft(char, [0, 0, 0], [[y - 14, width + 5, depth + 2, 0, z - 2], [y - 11, width + 11, depth + 9, 0, z - 2],
    [y + 1, width + 11, depth + 9, 0, z], [y + 5, width + 5, depth + 3, 0, z]], 8, undefined, rim)
  if (fine) {
    s.coat('paint').g.loft(id === 3 ? sand : bronze, [0, 0, 0], [[y - 4.6, width + 11.8, depth + 9.8, 0, z - 1], [y - 2.8, width + 11.8, depth + 9.8, 0, z - 0.8]], 8, undefined, rim)
  }
}

/** Non-reciprocating controls stay forward under automatic fire. */
function charger(id: number, material: Material) {
  if (id !== 2 && id !== 3) return
  const g = new Forge()
  const s = new Smith(g, true).coat('steel')
  if (id === 2) {
    s.rod(parkerized, [-29, 21.5, -177], [-45, 21.5, -177], 8, 8, 12)
    s.rod(char, [-41, 21.5, -177], [-62, 21.5, -177], 14, 16, 14)
    for (let x = -44; x >= -60; x -= 4) s.rod(gunmetal, [x, 21.5, -177], [x - 2, 21.5, -177], 16, 16, 14)
    s.rod(bronze, [-61, 21.5, -177], [-64, 21.5, -177], 15, 11, 14)
  } else {
    s.slab(parkerized, [[-192, 19.5], [-178, 19.5], [-174, 23], [-178, 26.5], [-192, 26.5]], -40, 19, 1.8)
    s.slab(gunmetal, [[-191, 15], [-177, 15], [-171, 23], [-177, 31], [-191, 31]], -56, 17, 2)
    for (const z of [-188, -184, -180]) s.slab(char, [[z, 18], [z + 2, 18], [z + 4, 28], [z + 2, 28]], -64, 2.7, 0.6)
    s.screw(-64.4, 23, -175, 4)
  }
  return new Mesh(g.geometry(), material)
}

function blade(g: Forge, fine: boolean) {
  const s = new Smith(g, fine)
  // Exposed full tang between two contoured, separately milled scales.
  s.coat('steel').hull(parkerized, [[-92, 9, 22, -21], [-62, 9, 18, -18], [-20, 9, 19, -20], [30, 9, 17, -17], [72, 9, 21, -22],
    [92, 9, 18, -18], [98, 9, 9, -13]], box(0.8, 0.95))
  s.coat('rubber')
  const scale = moulded(0.7, fine ? 14 : 8)
  for (const side of sides) {
    s.hull(char, [[-70, 8, 14, -15, side * 6], [-62, 12, 18, -19, side * 8], [-38, 15, 16, -16, side * 9], [-6, 16.5, 19, -20, side * 9.6],
      [26, 15, 16, -16, side * 9], [54, 14.5, 18, -18, side * 8.8], [74, 12, 20, -21, side * 7.8], [82, 7, 16, -17, side * 5.6]], scale)
    if (!fine) continue
    // Milled finger grooves and restrained bronze tube fasteners.
    for (let i = 0; i < 9; i++) {
      const z = -50 + i * 13
      s.slab(polymer, [[z, -13], [z + 4.5, -13], [z + 10, 12], [z + 5.5, 12]], side * 16.2, 3.2, 1)
    }
    s.coat('steel')
    for (const z of [-58, 70]) {
      s.rod(shade, [side * 11, 1, z], [side * 14.6, 1, z], 10.4, 10.4, 16)
      s.rod(bronze, [side * 11, 1, z], [side * 15, 1, z], 8.6, 8, 16)
      s.rod(shade, [side * 13, 1, z], [side * 15.2, 1, z], 4.6, 4.6, 14)
    }
    s.coat('rubber')
  }
  // Swept guard with a deliberate gap before the ricasso.
  s.coat('steel')
  s.slab(gunmetal, [[-83, 23], [-75, 26], [-69, 17], [-70, -18], [-77, -34], [-88, -37]], 0, 23, 2.6)
  if (fine) s.slab(bronze, [[-67, 17], [-63, 17], [-64, -17], [-68, -17]], 0, 27, 1)
  // Clip-point body, hollow bevel and polished edge meet along a rising plunge line.
  const flat: Pair[] = [[-0.62, 1], [0.62, 1], [1, 0.86], [1, -1], [-1, -1], [-1, 0.86]]
  s.hull(gunmetal, [[-291, 0.8, 8, 7], [-276, 3.6, 12, 6], [-254, 6.6, 17, 4.6], [-230, 8.6, 21.5, 2.4], [-219, 9.2, 21.5, 1.2], [-190, 9.6, 20, -1], [-150, 9.8, 19.2, -2],
    [-114, 9.8, 19.2, -2.6], [-105, 9.8, 19.2, -10], [-82, 9.8, 19.2, -14]], flat)
  const grind: Pair[] = [[-1, 1], [1, 1], [0.24, -1], [-0.24, -1]]
  s.hull(bare, [[-291, 0.8, 7, 6], [-276, 3.6, 6, -3], [-254, 6.6, 4.6, -10.6], [-230, 8.6, 2.4, -15.6], [-219, 9.2, 1.2, -17], [-190, 9.6, -1, -18.4],
    [-150, 9.8, -2, -18], [-114, 9.8, -2.6, -17], [-106, 9.7, -9.4, -15.4]], grind)
  if (!fine) return
  // The bright apex is narrow enough to catch light without becoming a white blade.
  s.hull(0xc3c8c9, [[-290, 0.5, 6.2, 5.2], [-276, 1.2, -1.6, -3.8], [-254, 2.1, -9, -11.6], [-230, 2.6, -13.8, -16.8], [-219, 2.8, -15.2, -18.2],
    [-190, 2.8, -16.6, -19.6], [-150, 2.8, -16.2, -19.2], [-116, 2.8, -15.4, -18], [-110, 1.8, -15, -16.4]], [[-1, 1], [1, 1], [0.1, -1], [-0.1, -1]])
  for (const side of sides) {
    s.slab(shade, [[-216, 9.6], [-210, 7.4], [-130, 7.4], [-124, 9.6], [-130, 11.8], [-210, 11.8]], side * 4.6, 0.9, 0)
  }
  for (let i = 0; i < 6; i++) s.slab(char, [[-121 + i * 5.6, 17], [-118.4 + i * 5.6, 17], [-117.8 + i * 5.6, 20.6], [-120.4 + i * 5.6, 20.6]], 0, 8.4, 0.5)
  g.label('EP-01', [-5.02, 1.2, -103], 17, 5.4, 'left', 'black')
}

function longGun(g: Forge, id: number, fine: boolean, action: Forge) {
  if (id === 2) vesper(g, fine, action)
  else if (id === 3) halcyon(g, fine, action)
  else longbow(g, fine, action)
}

/** Secondary sockets are children of the operator's grip. One skinned draw for the whole assembly. */
export const heldJoints = { grip: 2, slide: 13, magazine: 14, weak: 15, strong: 16, lever: 17 } as const

export function worldWeapon(g: Forge, id: number): void {
  const frame = g.part(heldJoints.grip), action = g.part(heldJoints.slide)
  if (!id) blade(frame, false)
  else {
    if (id === 1) pistol(frame, action, false)
    else longGun(frame, id, false, action)
    if (id === 2 || id === 3) {
      const z = id === 2 ? -177 : -183
      new Smith(g.part(heldJoints.lever), false).rod(parkerized, [-27, 22, z], [-63, 22, z], 9, 15, 7)
    }
    magazine(g.part(heldJoints.magazine), id, false)
  }
}

export function buildWeapon(id: number, material: Material) {
  const model = new Group()
  const frame = new Forge(), action = new Forge(), mag = new Forge()
  if (!id) blade(frame, true)
  else {
    if (id === 1) pistol(frame, action, true)
    else longGun(frame, id, true, action)
    magazine(mag, id, true)
  }
  addDetails(frame, action, mag, id)
  model.add(new Mesh(frame.geometry(), material))
  const slide = id ? new Mesh(action.geometry(), material) : undefined
  const clip = id ? new Mesh(mag.geometry(), material) : undefined
  if (slide) model.add(slide)
  if (clip) model.add(clip)
  const lever = charger(id, material)
  if (lever) model.add(lever)
  // A spent magazine has empty witness holes and no cartridge between the feed lips.
  const shell = new Forge()
  if (id) magazine(shell, id, false)
  const spent = id ? new Mesh(shell.geometry(), material) : undefined
  if (spent) { spent.visible = false; model.add(spent) }
  const gloves = hands(id, support[id], material)
  model.add(gloves.strong, gloves.weak)
  for (const arm of gloves.sleeves) model.add(arm.mesh)
  return { model, slide, clip, spent, lever, ...gloves }
}
