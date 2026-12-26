import { BufferGeometry } from 'three/webgpu'
import { Forge, sides } from './armoryGeometry'
import type { Point } from './armoryGeometry'
import { ash, dress, helmets, night, outward, shellArc, slate, soot, sweep } from './operatorHelmet'
import type { Dress, Outline, Slice } from './operatorHelmet'

// Same socket layout as the operator skeleton. The three helmet and carrier sockets hold one visual role each.
const joints = { spine: 0, skull: 1, left: 3, right: 8 }
const helmetSocket = 13, carrierSocket = 16

/** Flat webbing along a path. Four-sided spans need the diagonal of the requested width. */
function strap(g: Forge, color: number, path: Point[], width: number, thickness = 9) {
  for (let i = 1; i < path.length; i++) g.span(color, path[i - 1], path[i], width * 1.414, width * 1.414, 4, thickness / width)
}

/** A roll of slack cloth. The tilt buries one side in the limb, leaving a diagonal fold on the other. */
function slack(g: Forge, color: number, at: Point, w: number, d: number, tilt: number, roll: number, h = 17) {
  g.loft(color, at, [[-h, w * 0.9, d * 0.9], [0, w * 1.075, d * 1.075], [h, w * 0.88, d * 0.88]], 12, [tilt, 0, roll])
}

/** Narrow webbing loop around a limb. */
function loop(g: Forge, color: number, y: number, w: number, d: number, h = 11, x = 0, z = 0) {
  g.loft(color, [0, 0, 0], [[y - h, w, d, x, z], [y + h, w + 3, d + 3, x, z]], 14)
}

/** Closed-flap pouch with a rolled lid and pull tab. Faces -z before the turn. */
function pouch(g: Forge, d: Dress, at: Point, w: number, h: number, depth: number, tilt = 0, roll = 0) {
  const [x, y, z] = at
  g.finish = 'fabric'
  g.plate(d.pouch, x, y, z, w, h, depth, 7, tilt, roll, 6)
  g.plate(d.trim, x, y + h * 0.29, z - depth * 0.5, w + 3, h * 0.42, 10, 2.8, tilt, roll)
  g.plate(d.web, x, y + h * 0.05, z - depth * 0.5 - 5, w * 0.24, h * 0.34, 5, 1, tilt, roll)
}

function torso(g: Forge, d: Dress, def: boolean) {
  g.finish = 'fabric'
  // Jacket and trouser seat. Uneven rings give the side view a waist, a seat and pulled cloth.
  g.loft(d.cloth, [0, 0, 0], [[-568, 236, 170, 0, 4], [-548, 306, 208, 0, 6], [-500, 350, 236, 0, 7], [-452, 344, 230, 0, 5],
    [-404, 336, 222], [-368, 310, 208], [-300, 318, 216],
    [-190, 372, 244], [-108, 402, 250], [-58, 404, 238], [-20, 376, 216, 0, 2], [12, 304, 190, 0, 4], [40, 222, 172, 0, 5], [60, 178, 162, 0, 4]], 16)
  // The sleeve heads belong to the jacket, so raising an arm never exposes a ball joint.
  const deltoid: Slice[] = [[104, 0.9, 0.86, 0, 6], [160, 1.03, 1.02, 0, 2], [204, 1, 0.98, 0, -4], [236, 0.8, 0.78, 0, -10], [254, 0.44, 0.44, 0, -15]]
  const armhole: Outline = Array.from({ length: 14 }, (_, i) => [Math.cos(i * Math.PI / 7) * 77, Math.sin(i * Math.PI / 7) * 73])
  for (const s of sides) sweep(g, d.cloth, 'x', armhole, outward(s, deltoid), [0, -45, 0])
  // Shoulder caps also stay on the carrier. Attack wears one faceted plate, defence a matched pair.
  g.finish = 'paint'
  const cap: Outline = [[0, -38], [-76, -40], [-90, -8], [-76, 40], [-38, 72], [30, 76], [72, 44], [86, -6], [70, -40]]
  for (const s of def ? sides : [-1]) {
    sweep(g, def ? d.heavy : -0.44, 'x', cap, outward(s, [[136, 0.9, 0.9, 0, 2], [143, 1, 1, 0, 3], [206, 1.05, 1.02, 0, -4], [246, 0.9, 0.86, 0, -14], [272, 0.6, 0.5, 0, -30]]), [0, -45, 0])
    sweep(g, d.trim, 'x', cap, outward(s, [[122, 0.86, 0.88, 0, 2], [128, 0.96, 0.97, 0, 3], [144, 0.97, 0.98, 0, 3]]), [0, -45, 0])
    g.plate(d.shell, s * 188, 31, -2, def ? 38 : 54, def ? 8 : 10, 84, 2.8, 0, -s * 0.12)
    if (!def) g.plate(-0.76, s * 188, 38, 4, 16, 4, 56, 1, 0, -s * 0.12)
  }
  g.finish = 'fabric'
  g.loft(d.fold, [0, 0, 0], [[40, 150, 148], [128, 134, 148, 0, -4], [172, 104, 112, 0, -6]], 12)
  // Tall fitted collar with fine horizontal gathers and an offset closure.
  g.loft(d.fold, [0, 0, 0], [[36, 214, 184, 0, 4], [54, 211, 190, 0, 2], [62, 194, 180, 0, 1], [78, 196, 188, 0, 0],
    [87, 184, 181, 0, -2], [108, 188, 192, 0, -4], [116, 178, 184, 0, -4]], 14)
  g.plate(d.web, -34, 74, -92, 30, 82, 12, 4, 0.03, -0.1, 3)
  g.finish = 'steel'
  g.plate(ash, -36, 101, -100, 9, 13, 6, 2, 0.03, -0.1)

  g.finish = 'fabric'
  if (def) {
    // Defence wears a split guard that stands clear of the collar.
    g.finish = 'paint'
    for (const s of sides) {
      sweep(g, d.trim, 'x', [[-90, 34], [-106, 58], [-88, 92], [-34, 108], [26, 100], [48, 62], [34, 30]],
        outward(s, [[82, 1], [95, 1], [101, 0.9, 0.86, -3, 8]]), [0, -10, 0], [0, 0, -s * 0.14])
      sweep(g, d.heavy, 'z', [[s * 4, 78], [s * 62, 92], [s * 88, 70], [s * 82, 44], [s * 40, 28], [s * 4, 38]], [[-8, 0.93, 0.93, s * 3, 4], [-4, 1], [12, 1]], [0, -8, -101], [0.14, -s * 0.3, 0])
    }
  } else {
    // Attack uses a wrapped cowl, higher at the back and pulled down over one shoulder.
    const wrap: Slice[] = [[-20, 0.86], [-7, 1.04], [9, 1.02], [20, 0.84]]
    const roll: Outline = Array.from({ length: 14 }, (_, i) => {
      const a = i * Math.PI / 7, r = 1 + Math.sin(i * 2.4) * 0.028
      return [Math.cos(a) * 122 * r, Math.sin(a) * 111 * r]
    })
    sweep(g, d.cloth, 'y', roll, wrap, [-5, 41, 2], [0.13, 0, 0.1])
    sweep(g, d.fold, 'y', roll, wrap.map(([t, a]): Slice => [t * 0.86, a * 0.9]), [2, 70, -1], [0.16, 0.7, -0.09])
  }

  // Bound edge of the yoke, chest ID panel and retention loops above the rigid armour.
  // Each strap follows the slope from the collar to the front of the plate carrier.
  g.finish = 'fabric'
  for (const side of sides) {
    strap(g, d.fold, [[side * 49, 24, -106], [side * 66, -7, -113], [side * 56, -61, -131], [side * 51, -83, -154]], 16, 7)
    g.span(d.web, [side * 49, 13, -110], [side * 63, -15, -119], 3, 2.6, 5)
  }
  g.plate(soot, 0, -35, -130, 124, 51, 15, 6, -0.22, 0, 3)
  g.finish = 'tape'
  g.plate(d.web, 0, -35, -137, 114, 42, 6, 3, -0.22)
  for (const s of sides) {
    g.plate(slate, s * 52, -35, -140, 6, 36, 6, 1, -0.22)
    g.plate(ash, s * 51, -38, -143, 5, 7, 3, 1)
  }
  g.finish = 'paint'
  g.plate(night, 0, -36, -141, 91, 30, 6, 2)
  g.label(def ? 'P I E R' : 'E C H O', [0, -35, -144.6], 76, 17, 'front')
  g.plate(-0.72, 0, -55, -146, 82, 4, 5, 1)
  g.finish = 'fabric'
  for (const s of sides) {
    g.plate(d.fold, s * 27, -73, -146, 49, 15, 18, 3, -0.33)
    g.plate(d.web, s * 27, -73, -155, 31, 15, 4, 1, -0.33)
    g.plate(ash, s * 27, -73, -157, 18, 4, 3, 1, -0.33)
  }

  // Soft carrier bag, then a separate chipped ceramic insert held in by the harness.
  const bag = [[-1, 0.2], [-1, -0.3], [-0.78, -0.72], [-0.36, -0.97], [0.36, -0.97], [0.78, -0.72], [1, -0.3], [1, 0.2]]
  g.finish = 'fabric'
  g.loft(d.web, [0, 0, 0], [[-338, 252, 262], [-326, 288, 280], [-190, 306, 288], [-142, 300, 286], [-104, 250, 274], [-68, 186, 252], [-56, 168, 236]], 8, undefined, bag)
  g.loft(d.web, [0, 0, 0], [[-338, 252, 254], [-326, 288, 266], [-190, 306, 274], [-142, 300, 272], [-96, 250, 262], [-48, 190, 240], [-34, 168, 222]], 8, [0, Math.PI, 0], bag)
  g.loft(soot, [0, 0, 0], [[-328, 339, 234], [-200, 354, 244]], 16)
  g.finish = 'paint'
  if (def) {
    // Broad split plate with a separate abdominal lame.
    sweep(g, d.shell, 'z', [[-76, -74], [76, -74], [106, -108], [112, -150], [104, -188], [-104, -188], [-112, -150], [-106, -108]],
      [[-164, 0.93, 0.93, 0, -9], [-158, 1], [-135, 1]])
    sweep(g, d.heavy, 'z', [[-104, -192], [104, -192], [98, -234], [80, -248], [-80, -248], [-98, -234]], [[-160, 0.95, 0.9, 0, -22], [-154, 1], [-135, 1]])
  } else {
    // The angled lower cut shows the soft carrier and keeps the bright area off the waist.
    sweep(g, 0x96968f, 'z', [[-78, -76], [72, -76], [101, -110], [104, -143], [52, -186], [-60, -218], [-98, -206], [-108, -148], [-101, -110]],
      [[-164, 0.93, 0.93, 0, -10], [-158, 1], [-135, 1]])
    sweep(g, d.trim, 'z', [[108, -158], [58, -200], [-48, -231], [-40, -247], [92, -247], [110, -226]], [[-155, 0.95, 0.95, 2, -10], [-150, 1], [-135, 1]])
  }
  g.finish = 'fabric'
  sweep(g, soot, 'z', [[-52, -90], [54, -90], [80, -116], [80, -138], [-80, -138], [-80, -116]], [[-170, 0.98, 0.98, 0, -2], [-158, 1]])
  g.finish = 'paint'
  // Scuffed coating shows on the working edges.
  for (const [x, y, w, h, r] of [[-86, -196, 23, 3, 0.7], [96, -144, 3, 17, 0.12], [-97, -146, 3, 13, 0.05]]) {
    g.plate(def ? 0x6a604f : 0x5d6266, x, y, -164, w, h, 4, 0, 0, r)
  }
  // Squad tab: slanted for attack, split bars for defence.
  if (def) for (const y of [-107, -123]) g.plate(-0.76, 32, y, -171, 66, 10, 5, 2)
  else for (const x of [22, 46]) g.plate(-0.76, x, -114, -171, 15, 34, 5, 2, 0, -0.42)
  g.plate(d.mark, -34, -118, -170, 42, 7, 4, 1)
  g.plate(d.mark, -45, -130, -170, 20, 4, 4)

  for (const s of sides) {
    g.finish = 'fabric'
    strap(g, d.web, [[s * 76, -84, -152], [s * 86, -30, -124], [s * 96, 24, -86], [s * 100, 54, -30], [s * 100, 54, 34],
      [s * 94, 22, 92], [s * 80, -72, 132]], 49, 15)
    strap(g, d.trim, [[s * 87, -30, -133], [s * 97, 27, -93], [s * 101, 62, -30]], 21, 7)
    // Side adjusters make the open waist read as a cinched carrier.
    for (let i = 0; i < 2; i++) {
      strap(g, d.trim, [[s * 134, -232 - i * 54, -104], [s * 172, -234 - i * 54, -34], [s * 176, -232 - i * 54, 40]], 9, 24)
    }
    g.finish = 'polymer'
    g.plate(soot, s * 84, -50, -139, 53, 32, 13, 6, -0.45, 0, 4)
    g.finish = 'steel'
    g.plate(ash, s * 84, -49, -147, 27, 14, 7, 3, -0.45)
    g.finish = 'polymer'
    for (let i = 0; i < 2; i++) g.plate(slate, s * 146, -232 - i * 54, -91, 15, 31, 13, 2)
  }
  // Push-to-talk and coiled lead run off centre from the radio to the collar.
  g.plate(slate, -91, -7, -120, 26, 43, 21, 6, -0.6, 0.12, 3)
  g.finish = 'rubber'
  g.plate(soot, -92, -8, -130, 19, 28, 9, 3, -0.55)
  g.finish = 'steel'
  for (let i = 0; i < 4; i++) g.plate(ash, -92, -17 + i * 4, -141 + i * 2.4, 12, 1.6, 3)
  g.plate(0xe66e36, -92, 0, -131, 10, 3.5, 4, 0.8)
  g.finish = 'rubber'
  const lead: Point[] = [[-94, 13, -114], [-115, 38, -86], [-104, 72, -74], [-78, 92, -78]]
  for (let i = 1; i < lead.length; i++) g.span(night, lead[i - 1], lead[i], 9, 9, 6)

  // Magazine deck. Attack carries open rifle mags; defence carries broad utility pouches.
  g.finish = 'fabric'
  for (let i = 0; i < 3; i++) g.plate(d.trim, 0, -262 - i * 28, -140, 226 - i * 6, 11, 9, 1)
  if (def) {
    pouch(g, d, [-62, -298, -161], 98, 92, 45, 0.03)
    pouch(g, d, [45, -296, -161], 88, 88, 43, 0, -0.03)
    pouch(g, d, [122, -297, -129], 50, 98, 48, 0, 0.04)
  } else for (let i = -1; i <= 1; i++) {
    const x = i * 74 - 7, lean = i * -0.035
    g.finish = 'polymer'
    g.plate(soot, x, -249, -163, 48, 88, 25, 2.5, 0.05, lean)
    g.plate(slate, x, -208, -165, 52, 14, 30, 2, 0.05, lean)
    g.finish = 'fabric'
    g.plate(d.pouch, x, -298, -160, 65, 94, 41, 7, 0.02, lean, 6)
    g.plate(d.web, x, -281, -182, 66, 13, 7, 0, 0.02, lean)
    g.plate(d.trim, x, -317, -181, 13, 45, 6, 0, 0.02, lean)
  }

  // Belt, bright metal buckle and a restrained squad ribbon.
  g.finish = 'fabric'
  g.loft(d.web, [0, 0, 0], [[-430, 354, 246, 0, 4], [-388, 347, 238, 0, 2]], 16)
  g.finish = 'steel'
  g.plate(ash, 0, -409, -123, 70, 43, 13, 9, 0, 0, 4)
  g.finish = 'polymer'
  g.plate(night, 0, -409, -130, 41, 21, 6, 4)
  g.finish = 'fabric'
  strap(g, -0.62, [[43, -412, -127], [49, -462, -136], [45, -508, -135], [54, -540, -141]], 22, 5)
  pouch(g, d, [-116, -426, -96], 68, 86, 42, 0, 0.05)
  pouch(g, d, [150, -431, 40], 50, 104, 94)
  // Zip fly and diagonal pulled cloth.
  g.plate(d.fold, 0, -485, -112, 23, 104, 12, 3, 0.06)
  slack(g, d.cloth, [0, -486, 5], 336, 224, 0.12, 0.06, 20)
  slack(g, d.cloth, [0, -356, 0], 306, 206, -0.05, -0.05, 14)
  if (def) {
    // A split jacket tail gives defence a longer rear outline without restricting the hips.
    g.plate(d.cloth, 0, -494, 126, 252, 174, 15, 26, -0.09, 0, 5)
    g.plate(d.fold, 0, -494, 136, 12, 160, 8, 3, -0.09)
  }

  // Back panel and pack: a compact stack with visible lid, compression straps and grab loop.
  g.finish = 'fabric'
  const pack: Outline = def
    ? [[-118, -48], [118, -48], [138, -82], [138, -298], [112, -328], [-112, -328], [-138, -298], [-138, -82]]
    : [[-82, -34], [66, -34], [104, -92], [118, -256], [92, -322], [-96, -322], [-122, -262], [-116, -104]]
  sweep(g, d.pouch, 'z', pack, [[122, 1], [186, 1, 0.99], [202, 0.95, 0.95, 0, -9], [209, 0.82, 0.84, 0, -29]])
  sweep(g, d.trim, 'z', [[-90, -64], [84, -64], [100, -92], [102, -140], [-102, -140], [-104, -96]], [[196, 1], [212, 1], [217, 0.94, 0.88, 0, -11]])
  g.plate(d.trim, 0, -248, 208, 184, 98, 24, 12, 0, 0, 6)
  for (const x of [-68, 70]) {
    strap(g, d.web, [[x, -66, 218], [x, -146, 222], [x, -200, 214], [x, -312, 218]], 17, 6)
    g.finish = 'polymer'
    g.plate(soot, x, -166, 222, 25, 20, 9, 3)
    g.finish = 'fabric'
  }
  g.span(d.web, [-30, -38, 158], [30, -38, 158], 16, 16, 8)
  g.finish = 'paint'
  g.plate(-0.72, 0, -101, 219, 104, 27, 6, 5)
  g.plate(d.mark, def ? 0 : -20, -124, 219, def ? 104 : 62, 5, 5, 1)
  // Rolled shelter under the pack, secured by the same webbing.
  g.finish = 'fabric'
  g.span(d.cloth, [-128, -360, 142], [128, -360, 142], 74, 70, 12)
  for (const x of [-70, 72]) g.span(d.web, [x - 9, -360, 142], [x + 9, -360, 142], 80, 80, 12)
}

/** Load-out changes the outline, not just the badge: signal, recon mantle and breacher equipment. */
function roles(g: Forge, d: Dress, def: boolean) {
  g.joint = carrierSocket
  g.finish = 'polymer'
  g.plate(slate, -138, -96, 146, 60, 152, 62, 9, 0, 0.04, 6)
  g.plate(soot, -136, -16, 146, 46, 16, 48, 5, 0, 0.04, 3)
  g.finish = 'rubber'
  g.span(night, [-148, -10, 140], [-152, 108, 150], 15, 11, 8)
  g.span(night, [-152, 108, 150], [-161, 292, 176], 7, 4, 6)
  g.finish = 'fabric'
  strap(g, d.web, [[-166, -122, 112], [-168, -118, 150], [-138, -118, 183], [-106, -118, 180]], 16, 6)
  g.finish = 'paint'
  g.plate(-0.7, -138, -72, 180, 34, 12, 5, 2, 0, 0.04)
  g.finish = 'polymer'
  g.plate(soot, 112, -176, -139, 44, 74, 24, 6, 0.05, 0.15, 4)
  g.finish = 'glass'
  g.plate(0x16343a, 112, -168, -153, 31, 44, 4, 3, 0.05, 0.15)

  // Uneven mantle and satchel sling. Folds stay above the arms' working space.
  g.joint = carrierSocket + 1
  g.finish = 'fabric'
  const mantle: Outline = [[-206, -20], [-196, 40], [-160, 92], [-122, 112], [-70, 139], [-18, 129], [34, 141], [84, 126], [130, 122], [176, 72], [202, 18],
    [196, -44], [170, -98], [128, -114], [82, -140], [30, -131], [-24, -146], [-74, -131], [-122, -130], [-172, -96]]
  sweep(g, d.hood, 'y', mantle, [[-92, 0.96, 1.04, -4, 8], [-82, 1, 1.09, -4, 8], [-52, 1, 1.05, -2, 5], [-34, 0.955, 0.98, -2, 4],
    [-10, 0.9, 0.95, 0, 4], [10, 0.76, 0.84, 0, 3], [32, 0.62, 0.78, 0, 1], [58, 0.53, 0.7], [67, 0.49, 0.65]], [0, 0, 0], [0, 0, 0.09])
  slack(g, d.hood, [-6, -64, 6], 402, 268, 0.1, 0.17, 20)
  slack(g, d.hood, [2, 18, 2], 262, 212, 0.1, -0.09, 18)
  strap(g, d.trim, [[-128, -74, -142], [-32, -150, -179], [66, -224, -176], [142, -276, -112], [180, -344, -10]], 27, 8)
  g.finish = 'steel'
  g.plate(ash, -32, -150, -188, 39, 28, 8, 5, 0, 0.8, 3)
  g.finish = 'paint'
  g.plate(-0.72, -98, -66, -156, 49, 13, 5, 3, 0.12, 0.35)
  pouch(g, d, [196, -420, 36], 46, 128, 116)

  // Breacher: collar bolster, side plates, shell carrier and a tool stowed across the pack.
  g.joint = carrierSocket + 2
  g.finish = 'paint'
  for (const s of sides) {
    sweep(g, d.heavy, 'x', [[-96, -142], [84, -142], [100, -168], [94, -296], [62, -318], [-70, -318], [-104, -292], [-108, -170]],
      outward(s, [[166, 0.98], [182, 1], [190, 0.9, 0.92, 0, -18]]), [0, 0, 0], [0, 0, s * 0.045])
    g.finish = 'fabric'
    g.span(d.trim, [s * 146, 10, -58], [s * 146, 10, 70], 47, 47, 8, 0.7)
    g.finish = 'paint'
  }
  g.finish = 'fabric'
  g.plate(d.web, -72, -168, -172, 92, 56, 10, 4)
  for (let i = 0; i < 5; i++) {
    g.finish = 'polymer'
    g.span(def ? 0x5a3027 : 0x39444f, [-106 + i * 17, -188, -183], [-106 + i * 17, -151, -183], 15, 15, 8)
    g.finish = 'steel'
    g.span(0x8d7a50, [-106 + i * 17, -151, -183], [-106 + i * 17, -142, -183], 16, 16, 8)
  }
  g.finish = 'steel'
  g.span(slate, [-112, -302, 238], [100, 6, 236], 25, 25, 8)
  g.plate(ash, 112, 24, 236, 74, 36, 25, 7, 0, 0.94, 4)
  g.finish = 'rubber'
  g.span(soot, [-124, -320, 238], [-76, -250, 238], 34, 32, 8)
  g.finish = 'paint'
  g.plate(-0.7, 84, -17, 236, 18, 31, 29, 4, 0, -0.6)
}

function arm(g: Forge, s: number, d: Dress, def: boolean) {
  const id = s < 0 ? joints.left : joints.right
  const shell = shellArc.map(([u, v]) => [u * s, v])
  const wound = s > 0 ? shell : shell.reverse()
  g.joint = id
  g.finish = 'fabric'
  // Shoulder, biceps and sleeve compression above the elbow.
  g.loft(d.cloth, [0, 0, 0], [[-326, 78, 82], [-312, 104, 108], [-290, 111, 118, 0, 3], [-258, 113, 121, 0, -1],
    [-212, 126, 134, s * 2, 2], [-140, 137, 145, s * 3], [-78, 146, 154, s * 2], [-20, 142, 154], [24, 118, 132], [52, 66, 78]], 12)
  slack(g, d.cloth, [0, -244, 1], 115, 123, 0.2, s * 0.3, 15)
  slack(g, d.cloth, [s * 2, -122, 0], 138, 147, 0.26, -s * 0.18, 17)
  if (def) for (const y of [-203, -179]) loop(g, -0.6, y, 138, 147, 8, s * 2)
  else g.loft(s > 0 ? -0.62 : d.web, [0, 0, 0], [[-210, 137, 146, s * 2], [-172, 141, 150, s * 2]], 14)

  if (def) {
    // Three close overlapping lames, with the squad color confined to the middle one.
    g.finish = 'paint'
    g.loft(d.trim, [0, 0, 0], [[-144, 142, 146, s * 4], [-139, 156, 160, s * 5], [-100, 160, 166, s * 5]], 6, [0, 0, s * 0.03], wound)
    g.loft(-0.5, [0, 0, 0], [[-108, 154, 160, s * 6], [-102, 167, 173, s * 7], [-58, 168, 176, s * 7]], 6, [0, 0, s * 0.05], wound)
    g.loft(d.trim, [0, 0, 0], [[-62, 160, 168, s * 6], [-6, 158, 168, s * 5], [32, 118, 132, -s]], 6, [0, 0, s * 0.05], wound)
  } else if (s < 0) {
    // Two articulated lames continue the single shoulder plate down the support arm.
    g.finish = 'paint'
    g.loft(d.trim, [0, 0, 0], [[-160, 140, 142, s * 4, 4], [-153, 157, 160, s * 6, 3], [-112, 163, 170, s * 7]], 6, [0.08, 0, s * 0.05], wound)
    g.loft(d.heavy, [0, 0, 0], [[-124, 154, 160, s * 7, 3], [-116, 168, 175, s * 8, 2], [-48, 172, 180, s * 7], [8, 154, 166, s * 3], [36, 112, 126, -s * 3]], 6, [0.05, 0, s * 0.06], wound)
    g.loft(-0.5, [0, 0, 0], [[-105, 172, 180, s * 9, 2], [-78, 175, 183, s * 9, 1]], 6, [0.05, 0, s * 0.06], wound)
  } else {
    g.finish = 'fabric'
    g.plate(d.fold, s * 63, -88, 0, 22, 79, 90, 8, 0, s * 0.05, 5)
    g.plate(d.web, s * 70, -88, 0, 12, 72, 84, 7, 0, s * 0.05, 3)
    g.finish = 'paint'
    g.plate(d.mark, s * 77, -70, 0, 6, 9, 58, 2, 0, s * 0.05)
    g.plate(-0.72, s * 77, -98, 0, 6, 31, 58, 3, 0, s * 0.05)
  }

  g.joint = id + 1
  g.finish = 'fabric'
  g.loft(d.cloth, [0, 0, 0], [[-262, 88, 86], [-240, 101, 101, 0, 2], [-220, 94, 97], [-188, 106, 110, 0, -2],
    [-122, 120, 127, 0, 3], [-50, 124, 131, 0, 3], [-18, 114, 122], [12, 109, 116], [38, 78, 86], [50, 44, 52]], 12)
  g.finish = 'rubber'
  // Articulated elbow and gauntlet cuff.
  g.plate(soot, 0, 0, 47, 84, 102, 42, 25, -0.05, 0, 11)
  g.finish = 'paint'
  g.plate(d.trim, 0, -3, 67, 62, 66, 18, 20, -0.05, 0, 7)
  g.finish = 'fabric'
  loop(g, d.web, 22, 104, 112, 8)
  loop(g, d.web, -50, 126, 134, 9, 0, 3)
  slack(g, d.cloth, [0, -205, 0], 101, 103, -0.2, s * 0.16, 13)
  g.finish = 'leather'
  g.loft(soot, [0, 0, 0], [[-304, 78, 74], [-298, 90, 86], [-252, 105, 103], [-244, 96, 94]], 14)
  g.plate(slate, 0, -276, -43, 48, 30, 11, 6, 0, 0, 3)
  g.finish = 'paint'
  if (s < 0 || def) {
    sweep(g, d.trim, 'z', [[-32, -72], [32, -72], [45, -104], [38, -196], [22, -226], [-22, -226], [-38, -196], [-45, -104]],
      [[-79, 0.72, 0.84, 0, -24], [-67, 1], [-42, 1.12, 1, 0, 0]], [s * 7, 0, 0], [0, -s * 0.24, 0])
    g.plate(d.shell, s * 24, -152, -72, 30, 74, 7, 7, 0, 0, 2)
  }
  if (s < 0) {
    g.finish = 'polymer'
    g.plate(night, -s * 6, -226, -60, 58, 42, 20, 7, 0, 0, 4)
    g.finish = 'glass'
    g.plate(0x1d5256, -s * 6, -226, -72, 41, 27, 4, 2)
  }
}

function leg(g: Forge, s: number, d: Dress, def: boolean) {
  const id = (s < 0 ? joints.left : joints.right) + 2
  const shell = shellArc.map(([u, v]) => [v, -u])
  g.joint = id
  g.finish = 'fabric'
  g.loft(d.cloth, [0, 0, 0], [[-448, 98, 118], [-432, 130, 150], [-404, 141, 160, 0, 3], [-352, 146, 163, s * 2, -1],
    [-296, 159, 179, s * 3], [-204, 176, 198, s * 3], [-104, 187, 211, s * 2, 2], [-44, 186, 212], [0, 174, 203], [38, 140, 172], [54, 92, 120]], 14)
  // Diagonal creases are strongest at the hip and just above the knee.
  slack(g, d.cloth, [s * 2, -56, 0], 188, 212, 0.32, s * 0.24, 24)
  slack(g, d.cloth, [s * 2, -108, 2], 182, 205, -0.2, s * 0.3, 22)
  slack(g, d.cloth, [s * 2, -338, 0], 150, 168, 0.22, -s * 0.2, 17)
  slack(g, d.cloth, [0, -376, 0], 146, 164, -0.16, s * 0.2, 16)
  // Bellowed cargo pocket follows the thigh instead of standing out as a cube.
  sweep(g, d.cloth, 'x', [[-52, -156], [56, -150], [68, -174], [64, -276], [42, -296], [-50, -292], [-66, -270], [-62, -176]],
    outward(s, [[66, 1], [94, 1], [103, 0.92, 0.95, 0, -11]]))
  sweep(g, d.fold, 'x', [[-60, -146], [64, -142], [72, -188], [2, -202], [-66, -192]], outward(s, [[92, 1], [106, 0.98, 0.97, 0, -5]]))
  g.finish = 'polymer'
  g.plate(d.trim, s * 107, -187, 2, 5, 11, 15, 3)

  g.finish = 'fabric'
  for (const [y, w, depth] of def ? [[-128, 190, 212]] : s > 0 ? [[-146, 187, 210], [-318, 160, 180]] : [[-318, 160, 180]]) {
    loop(g, d.web, y, w + 5, depth + 5, 12, s * 2)
  }
  if (def) {
    g.finish = 'paint'
    // Separate thigh plate moves with the leg and stops short of the hip crease.
    g.loft(d.trim, [s * 6, 0, 0], [[-286, 96, 178], [-275, 122, 202], [-160, 142, 222], [-146, 120, 204]], 6, [0, -s * 0.22, 0], shell)
    g.loft(d.heavy, [s * 8, 0, 0], [[-200, 100, 214], [-194, 116, 224], [-172, 120, 228], [-165, 106, 220]], 6, [0, -s * 0.22, 0], shell)
  } else if (s > 0) {
    // Drop-leg holster is the attack-side silhouette below the belt.
    g.finish = 'polymer'
    g.plate(soot, s * 112, -226, -10, 25, 176, 76, 9, 0.04, 0, 5)
    g.plate(slate, s * 119, -240, -14, 26, 112, 48, 7, 0.04, 0, 4)
    g.plate(night, s * 117, -128, 10, 23, 76, 34, 6, -0.32, 0, 4)
    g.finish = 'fabric'
    strap(g, d.web, [[s * 98, 30, 8], [s * 116, -62, 8], [s * 119, -146, 8]], 28, 8)
  } else {
    g.finish = 'fabric'
    g.plate(d.pouch, s * 104, -234, -18, 34, 88, 74, 8, 0, 0, 6)
    g.plate(-0.55, s * 122, -218, -18, 5, 13, 42, 2)
  }

  g.joint = id + 1
  g.finish = 'fabric'
  // Trousers blouse over the boot, with a calf set behind the shin.
  g.loft(d.cloth, [0, 0, 0], [[-318, 112, 126], [-304, 140, 154, 0, 3], [-284, 149, 166, 0, 4], [-246, 144, 163, 0, 9],
    [-168, 144, 166, 0, 15], [-112, 146, 168, 0, 14], [-62, 136, 156, 0, 7], [2, 133, 149], [34, 118, 132], [54, 78, 92]], 14)
  slack(g, d.cloth, [0, -232, 9], 146, 164, 0.26, s * 0.16, 17)
  slack(g, d.cloth, [0, -266, 6], 149, 167, -0.12, -s * 0.18, 15)
  if (!def) slack(g, d.cloth, [0, -148, 14], 143, 165, 0.26, -s * 0.14, 16)
  // Soft base, shaped cap and separate lower hinge plate.
  g.finish = 'rubber'
  const cap: Outline = [[-28, 70], [-66, 65], [-92, 36], [-101, -6], [-92, -52], [-72, -96], [-26, -100]]
  sweep(g, soot, 'x', cap, [[-72, 0.72, 0.84, 0, -4], [-58, 0.9, 0.95], [-28, 1], [28, 1], [58, 0.9, 0.95], [72, 0.72, 0.84, 0, -4]])
  g.finish = 'paint'
  const knee: Outline = [[-60, 48], [-84, 52], [-106, 24], [-113, -10], [-103, -44], [-80, -58], [-60, -40]]
  sweep(g, d.trim, 'x', knee, [[-54, 0.76, 0.76], [-46, 0.88, 0.88], [-20, 1], [20, 1], [46, 0.88, 0.88], [54, 0.76, 0.76]])
  sweep(g, soot, 'x', [[-70, -58], [-99, -58], [-95, -88], [-74, -104]], [[-38, 0.88, 0.9, 0, -8], [-26, 1], [26, 1], [38, 0.88, 0.9, 0, -8]])
  g.finish = 'fabric'
  loop(g, d.web, 26, 134, 147, 9, 0, 3)
  loop(g, d.web, -82, 146, 166, 9, 0, 9)
  if (def) {
    g.finish = 'paint'
    g.loft(d.trim, [0, 0, 10], [[-290, 108, 146], [-280, 122, 164], [-128, 128, 178], [-116, 108, 162]], 6, [0, 0, 0], shell)
    g.plate(d.heavy, 0, -200, -80, 38, 104, 9, 11, -0.05)
  }

  g.finish = 'leather'
  g.loft(soot, [0, 0, 0], [[-430, 110, 132, 0, 2], [-404, 108, 130, 0, 4], [-368, 114, 136, 0, 5], [-326, 128, 148, 0, 5], [-306, 134, 154, 0, 5], [-298, 124, 142, 0, 5]], 14)
  g.finish = 'fabric'
  for (let i = 0; i < 4; i++) g.span(d.trim, [-28, -330 - i * 21, -66 + i * 2], [28, -339 - i * 21, -66 + i * 2], 10, 10, 4)

  g.joint = id + 2
  // Boot starts behind the ankle and narrows before the toe; heel and forefoot soles are separate.
  const last: Outline = [[-28 * s, -194], [14 * s, -200], [42 * s, -180], [54 * s, -132], [50 * s, -66], [42 * s, -6], [46 * s, 54], [36 * s, 92], [-32 * s, 92], [-43 * s, 54], [-41 * s, -8], [-50 * s, -76], [-51 * s, -140], [-44 * s, -178]]
  g.finish = 'rubber'
  sweep(g, night, 'y', last, [[-81, 0.99], [-77, 1.03], [-62, 1.05], [-56, 1.02]])
  sweep(g, slate, 'y', last, [[-60, 1.06], [-53, 1.05]])
  for (let i = 0; i < 4; i++) g.plate(soot, 0, -70, -152 + i * 31, 113, 14, 14)
  g.plate(night, 0, -69, 66, 98, 25, 68, 12)
  g.finish = 'leather'
  const upper: Outline = [[-20, -56], [-184, -56], [-197, -44], [-193, -22], [-168, -5], [-122, 10], [-84, 31], [-62, 62], [70, 66], [76, 20], [86, -14], [90, -56]]
  sweep(g, soot, 'x', upper, [[-53, 0.82, 0.58, -1, -23], [-39, 0.965, 0.92, 0, -4], [-18, 1], [18, 1], [39, 0.965, 0.92, 0, -4], [53, 0.82, 0.58, -1, -23]])
  g.finish = 'rubber'
  sweep(g, night, 'x', [[-130, -56], [-190, -56], [-203, -42], [-198, -19], [-170, -3], [-142, 2]],
    [[-49, 0.9, 0.62, -13, -21], [-35, 0.975, 0.93, -3, -4], [-15, 1], [15, 1], [35, 0.975, 0.93, -3, -4], [49, 0.9, 0.62, -13, -21]])
  sweep(g, night, 'x', [[50, -56], [42, -10], [66, 20], [84, 18], [93, -14], [96, -56]], [[-46, 0.88, 0.82, 4, -10], [-32, 0.99], [32, 0.99], [46, 0.88, 0.82, 4, -10]])
  g.finish = 'fabric'
  g.plate(d.trim, 0, 23, -88, 42, 9, 92, 3, 0.5, 0, 2)
  for (let i = 0; i < 4; i++) g.span(d.web, [-32, 5 + i * 14, -121 + i * 16], [32, 8 + i * 14, -121 + i * 16], 11, 11, 4)
  loop(g, d.web, 34, 116, 146, 9, 0, 4)
  g.finish = 'steel'
  g.plate(ash, s * 60, 34, -12, 8, 22, 27, 4)
}

/**
 * Drawn silhouettes leave the forge flat-shaded. Blend their shallow edges and keep bevels hard, so shells
 * read as moulded parts. Matching ring normals pass through unchanged.
 */
function mould(geometry: ReturnType<Forge['uniform']>['ally'], crease = 0.74) {
  const p = geometry.getAttribute('position').array, n = geometry.getAttribute('normal').array as Float32Array
  const joint = geometry.getAttribute('skinIndex').array
  const flat = Float32Array.from(n), limit = Math.cos(crease)
  const corners = new Map<string, number[]>()
  for (let v = 0; v < n.length / 3; v++) {
    const i = v * 3
    const key = `${joint[v * 4]},${Math.round(p[i] * 20)},${Math.round(p[i + 1] * 20)},${Math.round(p[i + 2] * 20)}`
    const group = corners.get(key)
    if (group) group.push(i)
    else corners.set(key, [i])
  }
  for (const group of corners.values()) for (const i of group) {
    let x = 0, y = 0, z = 0
    for (const j of group) if (flat[i] * flat[j] + flat[i + 1] * flat[j + 1] + flat[i + 2] * flat[j + 2] > limit) {
      x += flat[j]; y += flat[j + 1]; z += flat[j + 2]
    }
    const length = Math.hypot(x, y, z)
    if (length) { n[i] = x / length; n[i + 1] = y / length; n[i + 2] = z / length }
  }
}

/** Index just the chosen helmet and harness. All roles share vertex buffers and the same 13 bones. */
function rigVariants(kit: ReturnType<Forge['uniform']>) {
  const jointsByVertex = kit.ally.getAttribute('skinIndex')
  const source = kit.ally.index!.array
  const indices: number[][] = [[], [], []]
  for (let i = 0; i < source.length; i += 3) {
    // A Forge face is rigid. All three corners have the same original socket.
    const joint = jointsByVertex.getX(source[i])
    const role = joint < helmetSocket ? -1 : (joint - helmetSocket) % 3
    for (let k = 0; k < indices.length; k++) {
      if (role === -1 || role === k) indices[k].push(source[i], source[i + 1], source[i + 2])
    }
  }
  for (let i = 0; i < jointsByVertex.count; i++) {
    const joint = jointsByVertex.getX(i)
    if (joint >= helmetSocket) jointsByVertex.setX(i, joint < carrierSocket ? joints.skull : joints.spine)
  }
  const variant = (geometry: BufferGeometry) => {
    const result = new BufferGeometry()
    for (const [key, attr] of Object.entries(geometry.attributes)) result.setAttribute(key, attr)
    return result
  }
  const ally = indices.map(index => variant(kit.ally).setIndex(index))
  const enemy = ally.map(g => variant(kit.enemy).setIndex(g.index))
  return { ally, enemy, setEnemy: kit.setEnemy }
}

/** Shared uniform with three indexed equipment silhouettes per side. */
export function uniform(def: boolean) {
  const g = new Forge(), d = dress(def)
  torso(g, d, def)
  helmets(g, def, joints.skull, helmetSocket)
  roles(g, d, def)
  for (const s of sides) {
    arm(g, s, d, def)
    leg(g, s, d, def)
  }
  const kit = g.uniform()
  mould(kit.ally)
  return rigVariants(kit)
}
