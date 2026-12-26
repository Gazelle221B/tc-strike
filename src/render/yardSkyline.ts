import type { Vec3 } from '../game/layout'
import { Batch, Face, linear, random, tone } from './yardKit'
import type { Side } from './yardKit'
import { skyFrom, skySpan } from './yardTextures'
import type { Atlas } from './yardTextures'

const haze = '#dfeaea'
export const domeRadius = 122

/** Inward-facing dome; radius plus the playable half diagonal stays inside the camera's 160 m far plane. */
export function skyDome() {
  const dome = new Batch()
  const columns = 48
  const rings = [-12, 0, 8, 16, 26, 38, 50, 62, 76, 90]
  for (const degrees of rings) for (let i = 0; i <= columns; i++) {
    const a = i / columns * Math.PI * 2
    const e = degrees * Math.PI / 180
    const v = Math.min(0.998, Math.max(0.002, (degrees - skyFrom) / skySpan))
    dome.vertex([Math.sin(a) * Math.cos(e) * domeRadius, Math.sin(e) * domeRadius, -Math.cos(a) * Math.cos(e) * domeRadius],
      [0, 1, 0], i / columns * 2, v, linear('#ffffff'))
  }
  const row = columns + 1
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < columns; i++) {
    const k = r * row + i
    dome.triangle(k, k + 1, k + row + 1)
    dome.triangle(k, k + row + 1, k + row)
  }
  return dome
}

/** Four island ridges dissolving into sea mist, with one snow-capped peak as a north bearing. */
export function ridges() {
  const batch = new Batch()
  const up: Vec3 = [0, 1, 0]
  const count = 300
  const mix = (a: string, b: string, t: number): Vec3 => {
    const [p, q] = [linear(a), linear(b)]
    return p.map((v, i) => v + (q[i] - v) * t) as Vec3
  }
  const layers = [
    { r: 117, base: 15, wave: 5, crest: '#b3cbd8', seed: 1.3 }, { r: 113, base: 11.5, wave: 5, crest: '#93b4c4', seed: 4.1 },
    { r: 109, base: 8.5, wave: 4, crest: '#739caf', seed: 7.7 }, { r: 105, base: 5.5, wave: 3.4, crest: '#5b8793', seed: 2.2 },
  ]
  for (const [index, { r, base, wave, crest, seed }] of layers.entries()) {
    const first = batch.vertex([0, -20, -r], up, 0, 0, linear(haze)) + 1
    for (let i = 0; i <= count; i++) {
      const a = i / count * Math.PI * 2
      const ripple = Math.sin(a * 3 + seed) * 0.5 + Math.sin(a * 7 + seed * 2.3) * 0.32 + Math.sin(a * 17 + seed * 5) * 0.16 +
        Math.abs(Math.sin(a * 31 + seed)) * 0.13 + Math.sin(a * 67 + seed * 3) * 0.05
      let h = Math.max(2, base + wave * ripple)
      let snow = 0
      if (index === 0) {
        // Azimuth is measured clockwise from north; the volcano stands over the center lane.
        const offset = Math.abs(Math.atan2(Math.sin(a - 0.13), Math.cos(a - 0.13)))
        const cone = 40 * Math.exp(-offset * 5.4) - Math.max(0, 0.035 - offset) * 60
        if (cone > h) {
          h = cone + Math.sin(a * 90) * 0.18
          snow = 1
        }
      }
      const ground = -3
      const line = snow ? Math.min(h, 25 + Math.sin(a * 58) * 1.7 + Math.sin(a * 131) * 0.9) : h
      const x = Math.sin(a) * r
      const z = -Math.cos(a) * r
      const lit = 1 + 0.06 * Math.sin(a * 23 + seed) - 0.05 * Math.sin(a * 41)
      const p = (y: number): Vec3 => [x, y, z]
      batch.vertex(p(ground), up, 0, 0, linear(haze))
      batch.vertex(p(Math.min(line, h) * 0.45), up, 0, 0, mix(haze, crest, 0.55), lit)
      batch.vertex(p(line - 0.02), up, 0, 0, linear(crest), lit)
      batch.vertex(p(line), up, 0, 0, snow ? linear('#f3f7f6') : linear(crest), lit)
      batch.vertex(p(h + 0.001), up, 0, 0, snow ? linear('#fbfcfa') : linear(crest), lit)
      if (i === 0) continue
      for (let k = 0; k < 4; k++) {
        const b = first + i * 5 + k
        batch.triangle(b - 5, b, b + 1)
        batch.triangle(b - 5, b + 1, b - 4)
      }
    }
  }
  // Calm water closes the horizon for elevated spectator cameras.
  const center = batch.vertex([0, -3.2, 0], up, 0, 0, linear('#7fb2c2'))
  for (let i = 0; i <= 48; i++) {
    const a = i / 48 * Math.PI * 2
    const id = batch.vertex([Math.sin(a) * 118, -3.2, -Math.cos(a) * 118], up, 0, 0, linear(haze))
    if (i) batch.triangle(center, id, id - 1)
  }
  return batch
}

/** Ship-to-shore crane; `d` points from the quay toward the water. */
function shoreCrane(steel: Batch, x: number, z: number, dx: number, dz: number, color: string, accent: string, raised: boolean) {
  const at = (side: number, y: number, reach: number): Vec3 => [x + side * dz + reach * dx, y, z - side * dx + reach * dz]
  const legs = 6.4
  for (const side of [-legs, legs]) {
    for (const reach of [-7, 7]) {
      steel.beam(at(side, -2, reach), at(side * 0.86, 25, reach * 0.94), 1.25, color)
      steel.beam(at(side, -2, reach), at(side, 0.4, reach), 2.4, accent, 2.4)
    }
    steel.beam(at(side, 7.5, -7), at(side, 7.5, 7), 1, color)
    steel.beam(at(side, 7.5, -7), at(side * 0.88, 24, 6.6), 0.6, color)
    steel.beam(at(side * 0.86, 25, -7), at(side * 0.86, 25, 7), 1.1, color)
    steel.beam(at(side * 0.86, 25, 5), at(side * 0.3, 40, 2.4), 0.85, color)
    steel.beam(at(side * 0.86, 25, -6), at(side * 0.3, 40, 2.4), 0.6, color)
  }
  for (const reach of [-7, 7]) for (const y of [7.5, 24.6]) steel.beam(at(-legs, y, reach), at(legs, y, reach), 1, color)
  steel.beam(at(-2, 40, 2.4), at(2, 40, 2.4), 0.9, accent)
  const tip = (t: number, side: number, lift = 0): Vec3 => raised
    ? at(side, 26.4 + t * 27 + lift * 0.4, 7.5 + t * 10 - lift * 0.9) : at(side, 26.4 + lift, 7.5 + t * 30)
  for (const side of [-1.7, 1.7]) {
    steel.beam(at(side, 26.4, -17), at(side, 26.4, 7.5), 0.75, color, 1.2)
    steel.beam(tip(0, side), tip(1, side), 0.65, color, 1)
    steel.beam(tip(0, side, 1.9), tip(1, side, 1.5), 0.3, color)
    for (let i = 0; i < 12; i++) steel.beam(tip(i / 12, side, i & 1 ? 1.8 : 0), tip((i + 1) / 12, side, i & 1 ? 0 : 1.8), 0.24, color)
    steel.beam(at(side, 40, 2.4), tip(0.92, side, 1), 0.2, tone.slateDark)
    steel.beam(at(side, 40, 2.4), tip(0.5, side, 1), 0.2, tone.slateDark)
    steel.beam(at(side, 40, 2.4), at(side, 27, -16.4), 0.26, tone.slateDark)
  }
  for (const t of [0.15, 0.45, 0.75, 1]) steel.beam(tip(t, -1.7), tip(t, 1.7), 0.45, accent)
  steel.beam(at(0, 28.6, -14), at(0, 28.6, -7.5), 4.6, tone.white, 3.2)
  steel.beam(at(0, 30.3, -14.1), at(0, 30.3, -7.4), 4.8, accent, 0.4)
}

function freight(steel: Batch, ribs: Batch, min: Vec3, columns: number, rows: number, tiers: number, alongX: boolean, seed: number) {
  const next = random(seed)
  const colors = [tone.slate, tone.aqua, tone.cream, tone.blue, tone.orange, tone.white, tone.slateDark, tone.aquaDark]
  const [length, width, height] = [6.1, 2.44, 2.6]
  const sides: Side[] = ['n', 's', 'e', 'w']
  for (let c = 0; c < columns; c++) for (let r = 0; r < rows; r++) {
    const levels = tiers - Math.floor(next() * 2.4)
    for (let t = 0; t < levels; t++) {
      const x = min[0] + (alongX ? c * (length + 0.25) : r * (width + 0.1))
      const z = min[2] + (alongX ? r * (width + 0.1) : c * (length + 0.25))
      const y = min[1] + t * (height + 0.04)
      const lo: Vec3 = [x, y, z]
      const hi: Vec3 = [x + (alongX ? length : width), y + height, z + (alongX ? width : length)]
      const color = colors[Math.floor(next() * colors.length)]
      for (const side of sides) ribs.panel(new Face(lo, hi, side), 0, side === 'n' || side === 's' ? hi[0] - x : hi[2] - z, 0, height, { color, tile: [2.4, 4] })
      steel.box([x - 0.03, y + height - 0.14, z - 0.03], [hi[0] + 0.03, y + height, hi[2] + 0.03], { color, bevel: 0, shade: 0.9 })
      for (const px of [x, hi[0]]) for (const pz of [z, hi[2]]) steel.box([px - 0.08, y, pz - 0.08], [px + 0.08, y + height, pz + 0.08], { color, bevel: 0, shade: 0.82 })
    }
  }
}

/** Distant port. Nothing here casts shadows or enters the playable volume. */
export function skyline(steel: Batch, ribs: Batch, fixtures: Batch, atlas: Atlas) {
  // North quay, framed by the three southern sight lines.
  shoreCrane(steel, 26, -62, 0.25, -0.968, tone.vermilion, tone.white, true)
  shoreCrane(steel, -21, -58, 0, -1, tone.white, tone.vermilion, false)
  shoreCrane(steel, -53, -66, -0.2, -0.98, tone.blue, tone.white, true)
  // East and south quays keep the view composed for defenders too.
  shoreCrane(steel, 66, 20, 1, 0, tone.white, tone.vermilion, true)
  shoreCrane(steel, 40, 66, 0.3, 0.954, tone.aquaDark, tone.white, false)
  shoreCrane(steel, -70, 26, -1, 0, tone.vermilion, tone.white, true)

  freight(steel, ribs, [-41, 0, -30], 7, 3, 5, false, 21)
  freight(steel, ribs, [-10, 0, -40], 5, 2, 5, true, 8)
  freight(steel, ribs, [33, 0, -34], 4, 3, 4, false, 33)
  freight(steel, ribs, [-34, 0, 34], 4, 2, 5, true, 55)

  // Feeder ship berthed along the east wall.
  steel.box([46, -3, -46], [60, 6.5, 12], { color: tone.slateDark, bevel: 1.4, edge: 1 })
  steel.box([45.9, 5.4, -45], [60.1, 6.6, 11], { color: tone.white, bevel: 0.3 })
  freight(steel, ribs, [48, 6.6, -42], 5, 4, 4, false, 71)
  steel.box([47.5, 6.6, -6], [58.5, 19, 0], { color: tone.white, bevel: 0.3 })
  steel.box([45, 19, -6.6], [61, 22, 0.6], { color: tone.white, bevel: 0.3 })
  for (const side of ['w', 's'] as const) {
    const bridge = new Face([44.9, 19, -6.7], [61.1, 22, 0.7], side)
    fixtures.panel(bridge, 0.4, bridge.width - 0.4, 1.1, 2.5, { color: tone.white, rect: atlas.tower, out: 0.05 })
    const block = new Face([47.5, 6.6, -6], [58.5, 19, 0], side)
    for (let y = 2; y < 11; y += 2.7) fixtures.panel(block, 0.7, block.width - 0.7, y, y + 1, { color: tone.slate, rect: atlas.window, out: 0.05 })
  }
  steel.box([50.5, 21.9, -4.5], [55.5, 27, -0.5], { color: tone.blue, bevel: 0.3 })
  steel.box([50.4, 24, -4.6], [55.6, 25.2, -0.4], { color: tone.white, bevel: 0.05 })
  steel.tube([48.5, 22, -3], [48.5, 32, -3], 0.3, tone.white, 8, true, 0.12)

  // Southern terminal sheds, silos and lighthouse.
  for (const [x, z, w, d, h, color] of [[-18, 46, 26, 14, 11, tone.white], [13, 44, 24, 12, 9, tone.slate], [58, 46, 20, 18, 10, tone.cream]] as const) {
    const lo: Vec3 = [x - w / 2, 0, z - d / 2]
    const hi: Vec3 = [x + w / 2, h, z + d / 2]
    for (const side of ['n', 's', 'e', 'w'] as const) {
      const face = new Face(lo, hi, side)
      ribs.panel(face, 0, face.width, 0, h, { color, tile: [3.2, 3.2] })
      const panes = Math.floor(face.width / 5)
      for (let i = 0; i < panes; i++) fixtures.panel(face, (i + 0.15) * face.width / panes, (i + 0.85) * face.width / panes, h - 2.4, h - 1.2, { color: tone.white, rect: atlas.window, out: 0.05 })
    }
    steel.box([lo[0] - 0.4, h, lo[2] - 0.4], [hi[0] + 0.4, h + 0.6, hi[2] + 0.4], { color: tone.cream, bevel: 0.15 })
    for (let i = 0; i < 4; i++) steel.tube([lo[0] + w * (i + 0.5) / 4, h + 0.6, z], [lo[0] + w * (i + 0.5) / 4, h + 2, z], 0.9, tone.concreteCool, 12, true)
  }
  for (let i = 0; i < 4; i++) {
    const x = -44 + i * 6.2
    steel.tube([x, 0, 60], [x, 19, 60], 3, tone.cream, 20)
    steel.tube([x, 19, 60], [x, 20.4, 60], 3, tone.white, 20, true, 0.8)
    steel.tube([x, 14.4, 60], [x, 15.6, 60], 3.04, tone.blue, 20)
  }
  steel.tube([3, 0, 74], [3, 25, 74], 2.7, tone.white, 20, false, 1.7)
  for (const y of [7, 16]) steel.tube([3, y, 74], [3, y + 3.6, 74], 2.75 - y * 0.04, tone.vermilion, 20, false, 2.6 - y * 0.045)
  steel.tube([3, 25, 74], [3, 25.6, 74], 2.7, tone.slateDark, 20, true)
  steel.tube([3, 25.6, 74], [3, 28.4, 74], 1.3, '#fff3c4', 12)
  steel.tube([3, 28.4, 74], [3, 30.2, 74], 1.9, tone.vermilion, 16, true, 0.1)
}

/** Yard gantry No.7: the overhead landmark visible from every lane. Legs stand outside the sea wall. */
export function gantry(steel: Batch, ribs: Batch, trim: Batch) {
  const [z0, z1, y] = [-0.8, 2.6, 17.4]
  for (const z of [z0, z1]) {
    steel.box([-33, y, z - 0.45], [33, y + 1.5, z + 0.45], { color: tone.white, bevel: 0.06 })
    trim.box([-33, y + 0.5, z - 0.47], [33, y + 0.78, z + 0.47], { color: tone.vermilion, bevel: 0.01 })
    trim.box([-32, y + 1.5, z - 0.08], [32, y + 1.62, z + 0.08], { color: tone.steelDark, bevel: 0.01 })
  }
  for (const x of [-30.5, 30.5]) {
    for (const z of [z0 - 4.5, z1 + 4.5]) {
      const inner = z < 0 ? z0 : z1
      steel.beam([x, 0, z], [x, y + 0.4, inner], 1.1, tone.white)
      steel.beam([x, 5.2, z + (inner - z) * 0.3], [x, 9.4, z + (inner - z) * 0.54], 1.14, tone.vermilion)
    }
    steel.beam([x, 9, z0 - 2.6], [x, 9, z1 + 2.6], 0.7, tone.white)
    steel.beam([x, y + 0.8, z0 - 0.5], [x, y + 0.8, z1 + 0.5], 0.9, tone.white)
  }
  for (let x = -27; x <= 27; x += 6) steel.beam([x, y + 0.2, z0], [x, y + 0.2, z1], 0.3, tone.steel)
  const x = 0.6
  steel.box([x - 2.2, y + 1.6, z0 - 0.7], [x + 2.2, y + 2.3, z1 + 0.7], { color: tone.yellow, bevel: 0.08 })
  steel.box([x - 1.5, y + 2.3, z0 + 0.4], [x + 1.5, y + 3.7, z1 - 0.4], { color: tone.white, bevel: 0.1 })
  steel.box([x + 2.3, y - 1.8, -0.1], [x + 4.1, y + 0.1, 1.9], { color: tone.white, bevel: 0.1 })
  trim.box([x + 2.27, y - 1.35, -0.13], [x + 4.13, y - 0.45, 1.93], { color: tone.glass, bevel: 0.02 })
  const load: [Vec3, Vec3] = [[x - 3.05, 9.2, -0.32], [x + 3.05, 11.8, 2.12]]
  for (const dx of [-2.2, 2.2]) for (const z of [0.1, 1.7]) {
    trim.tube([x + dx * 0.7, y + 1.6, z], [x + dx, 12.5, z], 0.04, tone.ink, 5)
    trim.tube([x + dx, 11.8, z], [x + dx, 12.4, z], 0.07, tone.steel, 6)
  }
  steel.box([x - 3, 12.3, -0.2], [x + 3, 12.62, 0.2], { color: tone.yellow, bevel: 0.03 })
  steel.box([x - 3, 12.3, 1.6], [x + 3, 12.62, 2], { color: tone.yellow, bevel: 0.03 })
  steel.box([x - 0.6, 12.28, -0.2], [x + 0.6, 12.8, 2], { color: tone.yellow, bevel: 0.05 })
  for (const side of ['n', 's', 'e', 'w'] as const) {
    const face = new Face(...load, side)
    ribs.panel(face, 0, face.width, 0, 2.6, { color: tone.vermilion, tile: [2, 4] })
    for (const u of [0, face.width - 0.14]) steel.mount(face, u, u + 0.14, 0, 2.6, -0.1, 0.03, { color: tone.vermilion, shade: 0.8, bevel: 0.02 })
    for (const v of [0, 2.46]) steel.mount(face, 0, face.width, v, v + 0.14, -0.1, 0.03, { color: tone.vermilion, shade: 0.8, bevel: 0.02 })
  }
  steel.box([load[0][0], 9.18, load[0][2]], [load[1][0], 9.3, load[1][2]], { color: tone.vermilion, shade: 0.6, bevel: 0 })
  steel.box([load[0][0], 11.75, load[0][2]], [load[1][0], 11.8, load[1][2]], { color: tone.vermilion, shade: 0.9, bevel: 0 })
  return load
}
