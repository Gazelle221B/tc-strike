import { sides } from './armoryGeometry'
import type { Forge } from './armoryGeometry'
import { Smith, box, bronze, char, frost, gunmetal, parkerized, shade, signal } from './armoryParts'

const enamel = 0xe2dece, inlay = 0xb99561, blued = 0x26323c

/** Individually turned sockets and inset star drives, as seen over the player's shoulder. */
function fastener(s: Smith, x: number, y: number, z: number, d = 4) {
  s.coat('steel')
  s.lathe(shade, [[z - 0.7, d * 1.4], [z + 0.15, d * 1.4]], x, y, 14)
  s.lathe(parkerized, [[z, d], [z + 0.5, d], [z + 0.8, d * 0.85]], x, y, 12)
  for (let i = 0; i < 3; i++) s.g.plate(shade, x, y, z + 0.85, d * 0.6, d * 0.19, 0.2, 0, 0, 0.4 + i * Math.PI / 3)
}

/** The same cut-down chevron seen on the yard signage. */
function badge(s: Smith, x: number, y: number, z: number, size: number) {
  s.coat('paint')
  for (let i = 0; i < 3; i++) {
    const a = z - size * 0.56, b = y + size * (0.32 - i * 0.29)
    const c = z + size * (0.54 - i * 0.19), r = size * 0.16
    s.slab(i < 2 ? enamel : signal, [[a, b], [c, b], [c - r, b - r], [a - r, b - r]], x, 0.37, 0)
  }
}

function gripTexture(s: Smith) {
  // Inset grip pads with diagonal scallops. The extra relief is confined to the inspection mesh.
  const g = s.g
  for (const side of sides) {
    for (let row = 0; row < 5; row++) {
      const y = -55 - row * 14, z = 7 + row * 3.1
      g.finish = 'rubber'
      for (let col = 0; col < 5; col++) {
        const u = z - 9 + col * 4.25
        s.slab(blued, [[u - 0.8, y - 2.9], [u + 0.7, y - 2.9], [u + 3, y + 2.6], [u + 1.5, y + 2.6]],
          side * 21.85, 0.6, 0.17)
      }
    }
    s.screw(side * 22, -128, 23, 5.7)
  }
}

function sidearm(f: Smith, s: Smith) {
  const g = s.g
  // Rear notch, stepped sight tracks and a knurled breech face.
  for (const side of sides) {
    fastener(s, side * 10.3, 16, 52.4, 3.9)
    s.coat('steel')
    s.lathe(char, [[41.1, 6.7], [41.55, 6.7], [41.75, 4.3]], side * 11.4, 49, 14)
    s.coat('light').lathe(frost, [[41.75, 3.25], [42.08, 2.95]], side * 11.4, 49, 12)
    for (let i = 0; i < 3; i++) g.plate(gunmetal, side * 11.5, 44.6 + i * 0.86, 41.18, 12, 0.42, 0.6)
    s.screw(side * 18.8, 48.7, 34, 4)
  }
  s.coat('paint')
  for (let i = 0; i < 9; i++) {
    const y = 6.8 + i * 2.25, len = Math.abs(y - 16) > 6.6 ? 18 : 4
    if (len === 18) g.plate(gunmetal, 0, y, 52.46, len, 0.65, 0.47)
    else for (const side of sides) g.plate(gunmetal, side * 10, y, 52.46, len, 0.65, 0.47)
  }
  g.plate(inlay, 0, 30.5, 50.22, 10.4, 1.55, 0.9, 0.2)
  s.coat('steel')
  // Milled top channel and brass witness stripe. These ride with the moving slide.
  g.plate(char, 0, 40.06, -158, 9, 0.54, 99, 0.22)
  g.plate(inlay, 0, 40.3, -153, 1.6, 0.32, 65)
  g.plate(signal, 0, 40.7, -108, 8, 0.49, 3.9)
  for (const z of [-24, 3]) {
    g.plate(shade, 0, 40.09, z, 16, 0.42, 7)
    g.plate(parkerized, 0, 40.37, z + 0.25, 10, 0.31, 2)
  }
  badge(s, -23.9, 9, -116, 11)
  g.label('EP / 0019', [23.85, 11, -143], 49, 7.2, 'right', 'black')
  for (let i = 0; i < 4; i++) g.plate(i === 3 ? signal : shade, 23.85, 2.5, -128 - i * 10, 0.45, 0.95, 8.6)
  g.label('MK II', [-23.82, -0.6, -150], 20, 4.6, 'left')
  // A compact sealed light under the handguard with side switch, ring and scalloped shield.
  f.coat('steel').hull(blued, [[-215, 34, -33, -59], [-207, 43, -30, -67], [-128, 42, -30, -65],
    [-113, 32, -32, -54]], box(0.63, 0.54))
  f.lathe(char, [[-193, 33], [-220, 34], [-223, 36], [-235, 36], [-238, 33], [-238, 27], [-231, 25]], 0, -51, 24)
  f.lathe(bronze, [[-218, 35], [-221, 35]], 0, -51, 22)
  f.coat('glass').lathe(0x343e45, [[-231, 25], [-235, 20], [-235.5, 9]], 0, -51, 22)
  for (const side of sides) {
    f.coat('rubber').slab(shade, [[-200, -42], [-145, -42], [-140, -47], [-145, -57], [-202, -57]], side * 20.9, 3, 0.8)
    f.screw(side * 22.1, -49.5, -191, 6.5)
    f.coat('steel').slab(parkerized, [[-140, -44], [-117, -42], [-119, -50], [-140, -53]], side * 20.7, 4.5, 1.2)
  }
  f.g.label('MIST', [-22.6, -49, -164], 24, 8, 'left')
}

function optic(s: Smith) {
  const g = s.g
  // Windage dial with a milled edge and a recessed split pin.
  s.coat('steel')
  for (const [x, dx, d, color] of [[-22, -7, 18, shade], [-29, -2, 17, bronze], [-31, -5, 15.5, gunmetal], [-36, -0.6, 11, char]]) {
    s.rod(color, [x, 70.5, -55], [x + dx, 70.5, -55], d, d, 18)
  }
  for (let i = 0; i < 12; i++) {
    const theta = i * Math.PI / 6
    const y = 70.5 + 7.6 * Math.cos(theta), z = -55 + 7.6 * Math.sin(theta)
    s.rod(parkerized, [-31.5, y, z], [-35.5, y, z], 1.4, 1.4, 6)
  }
  s.slab(parkerized, [[-59, 68], [-58, 67], [-51, 73], [-52, 74]], -36.69, 0.53, 0)
  s.coat('paint')
  for (const side of sides) {
    g.plate(enamel, side * 10, 80.8, -56, 6, 0.62, 1.4)
    if (side > 0) g.plate(enamel, 10, 80.8, -56, 1.4, 0.63, 6)
    fastener(s, side * 15.5, 69.5, -37.8, 3.4)
  }
  g.label('03', [-30.74, 88.2, -90.6], 10, 6, 'left', 'black')
  g.plate(signal, 0, 116.4, -74, 8, 1.6, 3.6)
  g.plate(0xc4b18e, 0, 117.45, -80, 1.8, 1, 12)
  // Sling sockets and safety detent outside the receiver.
  s.coat('steel')
  for (const side of sides) {
    s.rod(shade, [side * 21, 5, 120], [side * 26, 5, 120], 17, 15, 18)
    s.rod(parkerized, [side * 25.8, 5, 120], [side * 27.2, 5, 120], 11, 11, 16)
    s.rod(shade, [side * 27, 5, 120], [side * 27.6, 5, 120], 8, 8, 12)
    s.screw(side * 23, -15, 220, 6)
  }
  g.label('07', [-24.1, 4.5, 174], 13, 6, 'left')
  badge(s, -34.95, -22, -112, 13)
  g.label('E P / 03', [34.4, -10, -33], 43, 8, 'right', 'black')
  g.label('HALCYON', [34.85, 21.4, -262], 48, 7, 'right', 'black')
}

function scope(s: Smith) {
  const g = s.g
  // Concentric rear retainer and a white zero mark against the rubber eyecup.
  s.coat('steel')
  // A closed strip leaves the curved ocular visible through the retainer.
  s.band(gunmetal, Array.from({ length: 36 }, (_, i) => {
    const a = i * Math.PI / 18
    return [29.2 * Math.cos(a), 108 + 29.2 * Math.sin(a)]
  }), 'front', 62.25, 1.8, 3.4, true, 0.32)
  for (let i = 0; i < 36; i++) {
    const a = i * Math.PI / 18, u = Math.cos(a), v = Math.sin(a)
    g.plate(i % 9 === 0 ? inlay : shade, 28.8 * u, 108 + 28.8 * v, 63.35, i % 9 === 0 ? 2.6 : 1.5, 0.75, 0.42, 0, 0, a)
  }
  g.plate(enamel, 0, 139.4, 48, 1.7, 1.7, 16, 0.35)
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12, u = Math.cos(a), v = Math.sin(a)
    const d = i % 6 === 0 ? 4.7 : 2.3, mark = i % 6 === 0 ? enamel : parkerized
    s.rod(mark, [-51.2, 108 + u * 14, -105 + v * 14], [-51.2, 108 + u * (14 - d), -105 + v * (14 - d)], 0.78, 0.78, 5)
    s.rod(mark, [14 * v, 157.3, -105 + 14 * u], [(14 - d) * v, 157.3, -105 + (14 - d) * u], 0.78, 0.78, 5)
  }
  g.label('W', [-51.65, 108, -105], 4.3, 5.4, 'left')
  g.label('E', [0, 157.77, -105], 4.8, 5, 'top')
  g.label('4X', [-37.87, 108, -254], 18, 8, 'left')
  badge(s, -32.46, -14, -156, 13)
  g.label('MIST 04', [30.75, -14, -30], 45, 8, 'right')
}

function compact(s: Smith) {
  const g = s.g
  fastener(s, 0, 16, 77.85, 8)
  for (const side of sides) {
    s.coat('steel')
    s.lathe(char, [[72, 16], [78, 15.3], [83, 12], [84, 10]], side * 20, 18, 14)
    s.lathe(inlay, [[83.2, 11], [85, 11]], side * 20, 18, 14)
    s.lathe(shade, [[164, 12], [170, 12]], side * 20, 18, 14)
    s.screw(side * 18, 62, 27, 5.6)
    s.rod(bronze, [side * 5, 63.5, 31.65], [side * 7, 63.5, 31.65], 2.2, 2.2, 7)
  }
  g.label('VESPER', [31.5, -5, -41], 43, 8, 'right')
  g.label('02', [-28.2, 6.8, 60], 11, 5, 'left')
  g.label('EP', [0, 27, 76.32], 11, 5, 'back')
  s.coat('rubber')
  for (const z of [-146, -127, -108]) g.plate(shade, -20, 11, z, 18, 1.2, 9, 0.4)
}

/** The magazine has its own silhouette during a reload and on the rotating display. */
function magazineTop(g: Forge, id: number) {
  const s = new Smith(g, true).coat('steel')
  const sidearm = id === 1
  const y = sidearm ? -66 : -23
  const z = sidearm ? 9 : -137
  const w = sidearm ? 29 : id === 2 ? 36 : 45
  const d = id < 3 ? 44 : 66
  g.plate(char, 0, y, z, w, 7, d, 2)
  g.plate(shade, 0, y + 3.4, z, w - 6, 2, d - 5, 0.9)
  for (const side of sides) {
    g.plate(parkerized, side * (w * 0.5 - 3.5), y + 4.9, z + 2, 5, 9, d - 7, 1.7, 0, side * 0.25)
    g.plate(gunmetal, side * (w * 0.5 - 3), y + 8, z + d * 0.19, 6.6, 3, d * 0.41, 0.9)
  }
  const p = z + d * 0.4
  s.lathe(0xd3a464, [[p, 11], [p - 1.4, 12], [p - 2, 9.5], [p - 4, 11.7], [z - d * 0.15, 11.5], [z - d * 0.2, 9]],
    0, y + 6, 14)
  s.lathe(0xbb724a, [[z - d * 0.2, 9], [z - d * 0.31, 8], [z - d * 0.41, 3]], 0, y + 6, 14)
  if (sidearm) {
    for (const side of sides) {
      g.plate(gunmetal, side * 15.1, -111, 8, 1.8, 64, 4, 0.75, -0.2)
      for (let i = 0; i < 5; i++) {
        const l = -138 + i * 14, a = 24.5 - i * 2.8
        s.rod(shade, [side * 15, l, a], [side * 16.1, l, a], 7.2, 7.2, 12)
        s.rod(inlay, [side * 16, l, a], [side * 16.5, l, a], 5.3, 5, 12)
      }
    }
    g.label('12', [-16.25, -79, 18], 9.5, 6.4, 'left', 'black')
    g.label('EP', [0, -156, 64.2], 21, 6, 'back')
  }
}

export function addDetails(frame: Forge, action: Forge, magazine: Forge, id: number) {
  const s = new Smith(frame, true)
  if (id === 0) {
    frame.label('MIST', [5.12, 0.6, -144], 32, 7.5, 'right', 'black')
    return
  }
  gripTexture(s)
  magazineTop(magazine, id)
  if (id === 1) {
    sidearm(s, new Smith(action, true))
    return
  }
  if (id === 2) compact(s)
  if (id === 3) optic(s)
  if (id === 4) scope(s)
  const z = id === 4 ? -104 : -108
  // Serialized wear plate and a fine paint tick at the moving carrier.
  action.finish = 'paint'
  action.plate(inlay, id === 2 ? -23.65 : id === 3 ? -26.6 : -23.1, id === 4 ? 17 : 25, -68, 0.42, 6.7, 2.6)
  const length = id === 4 ? 85 : 156
  const x = id === 2 ? -19.9 : -24.38
  for (let i = 0; i < 3; i++) {
    const p = 0.4 + i * 0.17
    const shift = (id === 3 ? -38 : id === 4 ? -12 : 13) * p ** 1.45
    const y = -23 - length * p
    magazine.label(String(3 - i), [x, y, id === 2 ? -121 + shift : z - 13 + shift], 4.1, 5.1, 'left')
  }
}
