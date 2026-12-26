import type { MapData } from '../game/sim'
import type { Vec3 } from '../game/layout'
import { Batch, Face, linear, macro, Occlusion, random, tone } from './yardKit'
import type { Side, Solid } from './yardKit'
import type { Atlas, Cell } from './yardTextures'

/*
 * Dressing rules, so the picture never lies about the simulation:
 *  - faces sit within 8 mm of the collision plane so bullet impacts stay visible on them,
 *  - cover keeps the exact silhouette of its collision box (relief stays within 3 cm),
 *  - below 2.7 m wall fittings are flat or protrude less than 8 cm,
 *  - anything spanning a lane starts above 5 m, higher than any reachable eye or muzzle.
 */
const sides: Side[] = ['n', 's', 'e', 'w']
const clearance = 5.15
const frameWidth = 0.15

export class Yard {
  readonly floor = new Batch()
  readonly concrete = new Batch()
  readonly ribs = new Batch()
  readonly steel = new Batch()
  readonly trim = new Batch()
  readonly fixtures = new Batch()
  readonly marks = new Batch()
  private readonly ao: Occlusion
  private readonly solid: Record<string, Solid>
  private readonly occupied = new Map<string, [u0: number, u1: number, y0: number, y1: number][]>()
  private readonly buttresses: { face: Face; u: number; top: number }[] = []
  private readonly ledges: { face: Face; y: number }[] = []

  constructor(private readonly map: MapData, private readonly atlas: Atlas) {
    this.ao = new Occlusion(map.solids)
    this.solid = Object.fromEntries(map.solids.map((s) => [s.id, s]))
    this.ground()
    this.markings()
    this.walls()
    this.pilasters()
    this.cover()
    this.halls()
    this.overhead()
    this.perimeter()
  }

  private face(id: string, side: Side) {
    const { min, max } = this.solid[id]
    return new Face(min, max, side)
  }

  // ---- shared parts -------------------------------------------------------------------------

  private reserve(face: Face, u0: number, u1: number, y0: number, y1: number) {
    const key = face.at(0, 0).join() + face.normal.join()
    const taken = this.occupied.get(key)
    if (taken) taken.push([u0, u1, y0, y1])
    else this.occupied.set(key, [[u0, u1, y0, y1]])
  }

  /** Flat transparent artwork on a wall, centred at u. */
  private paint(face: Face, cell: Cell, u: number, y: number, w: number, h: number, color: string, alpha = 1, out = 0.005) {
    if (cell !== 'drips') this.reserve(face, u - w / 2, u + w / 2, y, y + h)
    this.marks.panel(face, u - w / 2, u + w / 2, y, y + h, { color, alpha, rect: this.atlas[cell], out })
  }

  /** Opaque atlas plate with a slim folded frame. */
  private plate(face: Face, cell: Cell, u: number, y: number, w: number, h: number, color: string = tone.white, frame: string = tone.steelDark, out = 0.002) {
    this.reserve(face, u - w / 2 - 0.06, u + w / 2 + 0.06, y, y + h)
    this.fixtures.panel(face, u - w / 2, u + w / 2, y, y + h, { color, rect: this.atlas[cell], out })
    const t = Math.min(0.06, h * 0.08)
    const paint = { color: frame, bevel: 0.008 }
    this.trim.mount(face, u - w / 2 - t, u + w / 2 + t, y + h, y + h + t, 0, out + 0.03, paint)
    if (y > 0.05) this.trim.mount(face, u - w / 2 - t, u + w / 2 + t, y - t, y, 0, out + 0.03, paint)
    this.trim.mount(face, u - w / 2 - t, u - w / 2, y, y + h, 0, out + 0.03, paint)
    this.trim.mount(face, u + w / 2, u + w / 2 + t, y, y + h, 0, out + 0.03, paint)
  }

  private stripe(face: Face, u0: number, u1: number, y0: number, y1: number, color: string, alpha = 1, out = 0.004) {
    if (y1 - y0 > 0.9) this.reserve(face, u0, u1, y0, y1)
    const count = Math.max(1, Math.ceil((u1 - u0) / 2))
    const length = (u1 - u0) / count
    for (let i = 0; i < count; i++) {
      this.marks.panel(face, u0 + i * length, u0 + (i + 1) * length, y0, y1, { color, alpha, rect: this.solidPaint(length, y1 - y0), out })
    }
  }

  private solidPaint(w: number, h: number): [number, number, number, number] {
    // One metre covers half of the worn-paint cell so chips keep their real size.
    const [u, v, U, V] = this.atlas.paint
    return [u, v, u + (U - u) * Math.min(1, w / 2), v + (V - v) * Math.min(1, h / 2)]
  }

  private hazard(face: Face, u0: number, u1: number, y0: number, y1: number, color: string = tone.yellow, out = 0.006) {
    const [a, v, b, V] = this.atlas.hazard
    const span = (y1 - y0) * 8
    for (let u = u0; u < u1 - 0.01; u += span) {
      const end = Math.min(u1, u + span)
      this.marks.panel(face, u, end, y0, y1, { color, rect: [a, v, a + (b - a) * (end - u) / span, V], out })
    }
  }

  private lamp(face: Face, u: number, y = 3.1) {
    this.trim.mount(face, u - 0.24, u + 0.24, y, y + 0.16, 0, 0.13, { color: tone.steelDark, bevel: 0.02 })
    this.trim.mount(face, u - 0.2, u + 0.2, y - 0.07, y, 0.02, 0.11, { color: '#fffdf0', shade: 1.35, bevel: 0.02 })
  }

  /** Pipe run high on a wall with saddles. */
  private pipes(face: Face, u0: number, u1: number, y: number, colors: string[]) {
    colors.forEach((color, i) => {
      const height = y + i * 0.2
      this.steel.tube(face.at(u0, height, 0.13), face.at(u1, height, 0.13), 0.065, color, 8, true)
      for (let u = u0 + 1.1; u < u1; u += 3.3) {
        this.trim.tube(face.at(u, height, 0.13), face.at(u + 0.09, height, 0.13), 0.085, tone.steel, 8, true)
      }
    })
    for (let u = u0 + 0.5; u < u1; u += 2.2) {
      this.trim.mount(face, u, u + 0.07, y - 0.12, y + colors.length * 0.2 - 0.05, 0, 0.09, { color: tone.steelDark, bevel: 0.01 })
    }
  }

  private corner(face: Face, start: boolean, color: string = tone.yellow) {
    const [a, b] = start ? [0, 0.13] : [face.width - 0.13, face.width]
    this.trim.mount(face, a, b, 0.02, 1.35, -0.02, 0.016, { color, bevel: 0.008, ground: true })
    for (const y of [0.18, 0.68, 1.18]) this.trim.mount(face, (a + b) / 2 - 0.02, (a + b) / 2 + 0.02, y, y + 0.04, 0, 0.024, { color: tone.steel, bevel: 0.006 })
  }

  private rail(from: Vec3, to: Vec3, color: string = tone.yellow) {
    const length = Math.hypot(to[0] - from[0], to[2] - from[2])
    const posts = Math.max(1, Math.round(length / 1.8))
    const at = (t: number, y: number): Vec3 => [from[0] + (to[0] - from[0]) * t, from[1] + y, from[2] + (to[2] - from[2]) * t]
    for (const y of [0.55, 1.05]) this.trim.tube(at(0, y), at(1, y), 0.03, color, 6)
    this.trim.beam(at(0, 0.08), at(1, 0.08), 0.02, color, 0.16)
    for (let i = 0; i <= posts; i++) this.trim.tube(at(i / posts, 0), at(i / posts, 1.05), 0.032, color, 6)
  }

  // ---- floor --------------------------------------------------------------------------------

  private ground() {
    const [west, east, north, south] = this.map.bounds
    const step = 0.5
    const columns = (east - west) / step
    const rows = (south - north) / step
    const base = linear(tone.floor)
    const ids = new Map<number, number>()
    const up: Vec3 = [0, 1, 0]
    const vertex = (i: number, k: number) => {
      const key = k * (columns + 1) + i
      let id = ids.get(key)
      if (id === undefined) {
        const p: Vec3 = [west + i * step, 0, north + k * step]
        const shade = this.ao.at(p, up, this.ao.near(p, p)) * macro(p[0], 3, p[2])
        ids.set(key, id = this.floor.vertex(p, up, p[0] / 4, -p[2] / 4, base, shade))
      }
      return id
    }
    for (let k = 0; k < rows; k++) for (let i = 0; i < columns; i++) {
      const x = west + i * step
      const z = north + k * step
      if (this.map.solids.some(({ min, max }) => min[0] < x && max[0] > x + step && min[2] < z && max[2] > z + step)) continue
      const [a, b, c, d] = [vertex(i, k), vertex(i, k + 1), vertex(i + 1, k + 1), vertex(i + 1, k)]
      this.floor.triangle(a, b, c)
      this.floor.triangle(a, c, d)
    }
    // Tight contact shadows stay readable when the sun shadow map is disabled.
    for (const { id, min, max } of this.map.solids) {
      const outer = id.startsWith('OUT')
      const reach = max[1] - min[1] > 2.5 ? 0.6 : 0.34
      const [u, v, U, V] = this.atlas.grad
      const middle = (u + U) / 2
      const tint = linear('#2a2d33')
      for (const side of sides) {
        const face = new Face(min, max, side)
        const id = [[0, 0], [0, reach], [face.width, reach], [face.width, 0]].map(([a, out]) =>
          this.marks.vertex(face.at(a, 0.004, out), up, middle, out ? v : V, tint, 1, 0.42))
        this.marks.triangle(id[0], id[1], id[2])
        this.marks.triangle(id[0], id[2], id[3])
        if (!outer) this.fan(face, reach, tint)
      }
    }
  }

  /** Quarter-round falloff joining two contact strips. */
  private fan(face: Face, reach: number, tint: Vec3) {
    const [a, v, b, V] = this.atlas.grad
    const middle = (a + b) / 2
    const up: Vec3 = [0, 1, 0]
    const center = this.marks.vertex(face.at(0, 0.004), up, middle, V, tint, 1, 0.42)
    let last = -1
    for (let i = 0; i <= 5; i++) {
      const angle = i / 5 * Math.PI / 2
      const id = this.marks.vertex(face.at(-Math.sin(angle) * reach, 0.004, Math.cos(angle) * reach), up, middle, v, tint, 1, 0.42)
      if (last >= 0) this.marks.triangle(center, last, id)
      last = id
    }
  }

  private line(x0: number, z0: number, x1: number, z1: number, width: number, color: string, alpha = 0.92) {
    const vertical = x0 === x1
    const [from, to] = vertical ? [Math.min(z0, z1), Math.max(z0, z1)] : [Math.min(x0, x1), Math.max(x0, x1)]
    for (let at = from; at < to - 0.001; at += 2) {
      const length = Math.min(2, to - at)
      this.marks.ground(this.solidPaint(vertical ? width : length, vertical ? length : width),
        vertical ? x0 : at + length / 2, vertical ? at + length / 2 : z0,
        vertical ? width : length, vertical ? length : width, { color, alpha }, 0, 0.005)
    }
  }

  private stencil(cell: Cell, x: number, z: number, w: number, d: number, color: string, turn = 0, alpha = 0.92, y = 0.007) {
    this.marks.ground(this.atlas[cell], x, z, w, d, { color, alpha }, turn, y)
  }

  private groundHazard(x0: number, z0: number, x1: number, z1: number, color: string = tone.yellow) {
    const horizontal = x1 - x0 > z1 - z0
    const width = horizontal ? z1 - z0 : x1 - x0
    const [a, v, b, V] = this.atlas.hazard
    const length = horizontal ? x1 - x0 : z1 - z0
    for (let at = 0; at < length - 0.001; at += width * 8) {
      const part = Math.min(width * 8, length - at)
      const x = horizontal ? x0 + at + part / 2 : (x0 + x1) / 2
      const z = horizontal ? (z0 + z1) / 2 : z0 + at + part / 2
      this.marks.ground([a, v, a + (b - a) * part / (width * 8), V], x, z, part, width, { color, alpha: 0.95 }, horizontal ? 0 : 1, 0.0065)
    }
  }

  private markings() {
    const white = tone.white
    // Expressways: a quiet field of colour leads from both spawns to each site.
    const field = (x0: number, z0: number, x1: number, z1: number, color: string, alpha: number) =>
      this.marks.ground(this.solidPaint(0.4, 0.4), (x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0, { color, alpha }, 0, 0.004)
    for (const site of this.map.sites) {
      const [x0, x1, z0, z1] = site.bounds
      const color = site.id === 'A' ? tone.orange : tone.blue
      field(x0, z0, x1, z1, color, site.id === 'A' ? 0.08 : 0.12)
      for (const x of [x0 + 0.09, x1 - 0.09]) this.line(x, z0, x, z1, 0.18, color)
      for (const z of [z0 + 0.09, z1 - 0.09]) this.line(x0 + 0.18, z, x1 - 0.18, z, 0.18, color)
      for (const x of [x0, x1 - 1.6]) for (const z of [z0 + 0.32, z1 - 0.62]) this.groundHazard(x + 0.3, z, x + 1.4, z + 0.3, color)
    }
    this.stencil('siteA', 17.1, -10.7, 3.7, 3.7, tone.orange, 0, 0.95)
    this.stencil('siteB', -17.4, -11.6, 3.7, 3.7, tone.blue, 0, 0.95)

    // Center lane.
    for (const x of [-3.55, 3.55]) this.line(x, -1.9, x, 13.8, 0.1, white, 0.8)
    this.stencil('mid', 1.7, 10.6, 3, 1.12, white)
    this.stencil('arrow', -2.5, 11.6, 0.7, 1.4, white)
    this.stencil('arrow', 2.35, 4.6, 0.7, 1.4, white)
    this.stencil('mid', 2.25, -16.4, 3, 1.12, white, 2)
    this.stencil('arrow', 2.25, -10.8, 0.7, 1.4, white, 2)
    for (let i = 0; i < 6; i++) this.line(0.9 + i * 0.52, -13.95, 0.9 + i * 0.52, -13.05, 0.28, white, 0.85)

    // Cross connector: stop bars and coloured direction guides.
    this.line(4.4, -4, 14, -4, 0.12, tone.orange, 0.85)
    this.line(-14, -4.0, -4.4, -4.0, 0.12, tone.blue, 0.85)
    this.stencil('letterA', 6.2, -3.05, 0.95, 1.1, tone.orange, 3)
    this.stencil('chevrons', 7.6, -3.05, 0.7, 1.3, tone.orange, 3)
    this.stencil('letterB', -6.2, -3.05, 0.95, 1.1, tone.blue, 1)
    this.stencil('chevrons', -7.6, -3.05, 0.7, 1.3, tone.blue, 1)

    // A long.
    this.line(18.6, -1.7, 18.6, 15.6, 0.12, tone.orange, 0.9)
    this.line(25.4, -1.7, 25.4, 10.8, 0.12, white, 0.8)
    this.stencil('long', 23.4, 14.8, 3, 1.12, tone.orange)
    this.stencil('arrow', 23.6, 9.2, 0.75, 1.5, white)
    this.stencil('arrow', 23.6, 2.2, 0.75, 1.5, white)
    this.groundHazard(23.05, -2.75, 25.95, -2.3)
    this.stencil('letterA', 24.5, -0.7, 0.95, 1.1, tone.orange)

    // B tunnel.
    this.line(-18.6, -1.7, -18.6, 15.6, 0.12, tone.blue, 0.9)
    this.line(-21.4, 2.3, -21.4, 11.8, 0.12, white, 0.8)
    this.stencil('tunnel', -20.1, 14.6, 3, 1.12, tone.blue)
    this.stencil('arrow', -20, 10.2, 0.75, 1.5, white)
    this.stencil('arrow', -20, 4.6, 0.75, 1.5, white)
    this.stencil('letterB', -20, 0.6, 0.95, 1.1, tone.blue)

    // Attack apron: three colour-coded departures.
    this.stencil('berth', 0, 19.3, 5.2, 1.3, white)
    for (const x of [-7.5, 7.5]) this.line(x, 16.6, x, 23.4, 0.12, white, 0.8)
    this.line(-7.44, 23.34, 7.44, 23.34, 0.12, white, 0.8)
    this.line(8, 20, 18.4, 20, 0.16, tone.orange, 0.9)
    this.line(-18.4, 20, -8, 20, 0.16, tone.blue, 0.9)
    this.stencil('letterA', 15.4, 18.7, 1.1, 1.3, tone.orange, 3)
    this.stencil('chevrons', 17.2, 18.7, 0.8, 1.5, tone.orange, 3)
    this.stencil('letterB', -15.4, 18.7, 1.1, 1.3, tone.blue, 1)
    this.stencil('chevrons', -17.2, 18.7, 0.8, 1.5, tone.blue, 1)

    // Defence quay.
    this.stencil('port', 0, -20.3, 4.4, 1.32, white, 2)
    for (const x of [-6.8, 6.8]) this.line(x, -23.4, x, -19.4, 0.12, white, 0.8)
    this.stencil('letterA', 11.6, -20.2, 0.95, 1.1, tone.orange, 3)
    this.stencil('chevrons', 13, -20.2, 0.7, 1.3, tone.orange, 3)
    this.stencil('letterB', -11.6, -22.5, 0.95, 1.1, tone.blue, 1)
    this.stencil('chevrons', -13, -22.5, 0.7, 1.3, tone.blue, 1)

    // Flush crane rails, drains, covers and traffic marks.
    for (const z of [22.55, 23.75, -23.15]) {
      const y = 0.0045
      this.fixtures.ground(this.solidPaint(0.1, 0.1), 0, z, 52, 0.17, { color: '#6d7070' }, 0, y)
      this.fixtures.ground(this.solidPaint(0.1, 0.1), 0, z, 52, 0.07, { color: '#b6b9b4' }, 0, y + 0.002)
    }
    const drain = (x: number, z: number, length: number, vertical: boolean) => {
      for (let at = 0; at < length - 0.1; at += 1.2) {
        const part = Math.min(1.2, length - at)
        const [u, v, U, V] = this.atlas.grate
        this.fixtures.ground([u, v, u + (U - u) * part / 1.2, V], vertical ? x : x + at + part / 2, vertical ? z + at + part / 2 : z,
          part, 0.26, { color: tone.white, shade: 0.86 }, vertical ? 1 : 0, 0.0045)
      }
    }
    drain(-3.8, -1.4, 15, true)
    drain(18.22, -1.4, 16.8, true)
    drain(-18.22, -1.4, 16.8, true)
    drain(14.22, -18, 11.4, true)
    drain(-14.22, -18, 11.4, true)
    drain(4.6, 16.24, 13, false)
    drain(-17.6, 16.24, 13, false)
    for (const [x, z] of [[-1.7, 4.6], [22.8, -5.6], [-23.8, -5.1], [7.2, 21.6], [-7.6, -20.7], [16.6, -20.6], [-24.4, 14.6]]) {
      this.marks.ground(this.atlas.manhole, x, z, 0.8, 0.8, { color: tone.white, alpha: 0.95 }, 0, 0.0055)
    }
    const next = random(77)
    for (const [x, z, turn] of [[-2.2, 8, 0], [2.4, 0, 0], [21, 10.5, 0], [24.6, 4.6, 0], [-20, 7.5, 0], [12, 21.4, 1], [-12.6, 21.2, 1], [16.4, -15.4, 0], [-23.2, -13.2, 0], [11, -3.2, 1], [-12.8, -2.8, 1], [9.6, -20.6, 1]]) {
      this.stencil('tyre', x + (next() - 0.5) * 0.4, z, 1.7, 5.2, '#4a4742', turn, 0.15, 0.0052)
    }
    for (let i = 0; i < 38; i++) {
      const size = 1.2 + next() * 2.6
      this.stencil('stain', (next() - 0.5) * 48, (next() - 0.5) * 44, size, size * (0.6 + next() * 0.5), i % 3 ? '#5d564c' : '#f6efe0', i & 3, 0.34, 0.0048)
    }
  }

  // ---- walls --------------------------------------------------------------------------------

  private walls() {
    const next = random(5)
    for (const solid of this.map.solids) {
      const height = solid.max[1] - solid.min[1]
      if (height < 3 || solid.id === 'T1' || solid.id === 'P1') continue
      const outer = solid.id.startsWith('OUT')
      const clad = solid.id === 'H3' ? tone.slate : solid.id === 'H4' ? tone.aqua : undefined
      const eastern = solid.min[0] >= 4 || solid.id === 'OUT_E'
      const western = solid.max[0] <= -4 || solid.id === 'OUT_W'
      const accent = eastern ? tone.orange : western ? tone.blue : tone.slate
      const opening = this.map.shutters?.find((s) => s.id === solid.id)
      if (opening) this.reveal(opening)
      this.concrete.box([solid.min[0], solid.max[1] - 0.02, solid.min[2]], [solid.max[0], solid.max[1] + 0.02, solid.max[2]],
        { color: tone.concrete, bevel: 0, uv: 4 })
      for (const side of sides) {
        const face = new Face(solid.min, solid.max, side)
        const inside = !outer || (solid.id === 'OUT_E' ? side === 'w' : solid.id === 'OUT_W' ? side === 'e' : solid.id === 'OUT_N' ? side === 's' : side === 'n')
        if (!inside) {
          this.concrete.panel(face, 0, face.width, 0, height, { color: tone.concreteCool, tile: [4, 4] })
          continue
        }
        const base = clad ? 0.92 : 0.3
        const top = height - 0.42
        const cut = opening && (side === 'n' || side === 's') ? opening : undefined
        const opt = { tile: [4, 4] as [number, number], ao: this.ao }
        this.concrete.panel(face, 0, face.width, 0, base, { ...opt, color: clad ? tone.concreteCool : tone.concreteDark })
        if (clad) {
          this.ribs.panel(face, 0, face.width, base, top, { ...opt, tile: [1.6, 1.6], color: clad })
          this.ledges.push({ face, y: base })
        } else if (cut) {
          const a = Math.min(face.u(cut.min[0]), face.u(cut.max[0]))
          const b = Math.max(face.u(cut.min[0]), face.u(cut.max[0]))
          const low = cut.min[1] - solid.min[1]
          const high = cut.max[1] - solid.min[1]
          const wall = { ...opt, color: tone.concrete }
          const sill = low - frameWidth, lintel = high + frameWidth
          this.concrete.panel(face, 0, face.width, base, sill, wall)
          this.concrete.panel(face, 0, a - frameWidth, sill, lintel, wall)
          this.concrete.panel(face, b + frameWidth, face.width, sill, lintel, wall)
          this.concrete.panel(face, 0, face.width, lintel, top, wall)
          this.shutterFrame(face, a, b, low, high)
        } else {
          this.concrete.panel(face, 0, face.width, base, top, { ...opt, color: outer ? tone.concreteCool : tone.concrete })
        }
        this.concrete.panel(face, 0, face.width, top, height, { ...opt, color: tone.concrete })
        this.stripe(face, 0, face.width, top + 0.05, top + 0.19, accent, 0.95)
        // Continuous coping catches the sun and gives every wall a finished edge.
        this.trim.mount(face, -0.05, face.width + 0.05, height - 0.13, height + 0.05, -0.3, 0.07, { color: tone.cream, bevel: 0.025 })
        if (face.width > 3) {
          const count = Math.max(1, Math.round(face.width / 4.6))
          for (let i = 0; i <= count; i++) {
            const u = i === 0 ? 0.16 : i === count ? face.width - 0.16 : face.width * i / count
            if (!clad && face.width > 6) {
              this.buttresses.push({ face, u, top: outer ? 3.36 : top })
            }
            if (i < count && next() > 0.25) {
              const w = 1.5 + next()
              const y = height - 1.6 - next() * 0.5
              if (!cut) this.paint(face, 'drips', u + 0.4 + w / 2, y, w, 1.35, i % 2 ? '#7a6a58' : '#66706f', 0.32)
            }
          }
        }
        this.marks.panel(face, 0, face.width, 0, 0.7, { color: '#4f463b', alpha: 0.2, rect: this.atlas.grad, out: 0.003 })
      }
    }
    this.hallFittings()
    this.gates()
  }

  /** The liner is flush with the four collision edges, including its recessed-looking seams. */
  private reveal({ min: [x, y, z], max: [X, Y, Z] }: Solid) {
    const depths = [z, z + 0.07, z + 0.09, Z - 0.09, Z - 0.07, Z]
    for (const [i, color] of [tone.steel, tone.ink, tone.steelDark, tone.ink, tone.steel].entries()) {
      const a = depths[i], b = depths[i + 1]
      this.steel.oriented([[x, y, a], [X, y, a], [X, y, b], [x, y, b]], [0, 1, 0], color)
      this.steel.oriented([[x, Y, a], [X, Y, a], [X, Y, b], [x, Y, b]], [0, -1, 0], color, 0.72)
      for (const u of [x, X]) {
        this.steel.oriented([[u, y, a], [u, Y, a], [u, Y, b], [u, y, b]], [u === x ? 1 : -1, 0, 0], color, 0.85)
      }
    }
  }

  private shutterFrame(face: Face, a: number, b: number, low: number, high: number) {
    const t = frameWidth
    this.reserve(face, a - t, b + t, low - t, high + t)
    for (const u of [a - t, b]) {
      this.steel.panel(face, u, u + t, low, high, { color: tone.slateDark })
      for (const y of [low + 0.08, high - 0.26]) {
        this.trim.panel(face, u + 0.025, u + t - 0.025, y, y + 0.18, { color: tone.orange, out: 0.007 })
      }
    }
    for (const y of [low - t, high]) {
      this.steel.panel(face, a - t, b + t, y, y + t, { color: tone.ink })
      this.trim.panel(face, a - t, b + t, y + 0.025, y + t - 0.025, { color: tone.steelDark, out: 0.003 })
      for (const u of [a - t / 2, a + 0.5, b - 0.5, b + t / 2]) {
        this.trim.tube(face.at(u, y + t / 2, 0.003), face.at(u, y + t / 2, 0.008), 0.026, tone.steel, 6, true)
      }
    }
  }

  /** Raised strips are placed last so they never cut through a sign, door or opening. */
  private pilasters() {
    for (const { face, y } of this.ledges) {
      const taken = (this.occupied.get(face.at(0, 0).join() + face.normal.join()) ?? []).filter((r) => r[2] < y + 0.05 && r[3] > y - 0.03)
      let from = 0
      for (const [a, b] of [...taken.sort((p, q) => p[0] - q[0]), [face.width, face.width]]) {
        if (a - from > 0.05) this.trim.mount(face, from, a, y - 0.03, y + 0.05, 0, 0.03, { color: tone.white, bevel: 0.012 })
        from = Math.max(from, b)
      }
    }
    for (const { face, u, top } of this.buttresses) {
      const taken = this.occupied.get(face.at(0, 0).join() + face.normal.join()) ?? []
      if (taken.some(([a, b, low]) => low < top && a < u + 0.2 && b > u - 0.2)) continue
      this.concrete.mount(face, u - 0.16, u + 0.16, 0, top, -0.01, 0.03, { color: tone.concrete, bevel: 0.012, uv: 4, ground: true })
    }
  }

  private hallFittings() {
    // Hall 1: export shed, warm concrete.
    const h1w = this.face('H1', 'w')
    const h1e = this.face('H1', 'e')
    const h1s = this.face('H1', 's')
    const h1n = this.face('H1', 'n')
    for (const u of [4.6, 10.4]) this.plate(h1w, 'window', u, 2.55, 2.4, 0.8)
    this.plate(h1w, 'door', h1w.u(12.2), 0, 1.5, 2.15, tone.slate)
    this.plate(h1w, 'voltage', h1w.u(13.7), 1.25, 0.42, 0.55)
    this.paint(h1w, 'n1', h1w.u(8), 0.95, 1.05, 1.3, tone.slate, 0.9)
    this.plate(h1w, 'cabinet', h1w.u(0.2), 0.35, 0.95, 1.4, '#c9d3d2')
    this.pipes(h1w, 0.4, h1w.width - 0.4, 3.46, [tone.aqua])

    this.plate(h1e, 'shutter', h1e.u(10.8), 0, 3.4, 2.75, tone.slate)
    this.plate(h1e, 'shutter', h1e.u(3.4), 0, 3.4, 2.75, tone.white)
    this.hazard(h1e, h1e.u(10.8) - 1.7, h1e.u(10.8) + 1.7, 0.02, 0.24, tone.yellow, 0.005)
    this.hazard(h1e, h1e.u(3.4) - 1.7, h1e.u(3.4) + 1.7, 0.02, 0.24, tone.yellow, 0.005)
    this.paint(h1e, 'n3', h1e.u(7.1), 1.1, 1.1, 1.4, tone.orange, 0.92)
    this.plate(h1e, 'safety', h1e.u(13.9), 1.35, 1.25, 0.86)
    this.pipes(h1e, 0.4, h1e.width - 0.4, 3.12, [tone.yellow, tone.steel])
    for (const z of [0.4, 7.1, 14.6]) this.lamp(h1e, h1e.u(z), 2.82)

    this.plate(h1s, 'shutter', h1s.u(7.2), 0, 3.4, 2.75, tone.slate)
    this.hazard(h1s, h1s.u(7.2) - 1.7, h1s.u(7.2) + 1.7, 0.02, 0.24, tone.yellow, 0.005)
    this.plate(h1s, 'door', h1s.u(13.6), 0, 1.5, 2.15, tone.slate)
    this.plate(h1s, 'gateA', h1s.u(15.9), 2.62, 3.2, 0.7)
    this.paint(h1s, 'letterA', h1s.u(16.2), 0.75, 1.35, 1.6, tone.orange, 0.95)
    for (const x of [4.8, 9.6, 13.6]) this.lamp(h1s, h1s.u(x), 2.95)

    this.plate(h1n, 'louver', h1n.u(7), 2.3, 1.7, 0.9)
    this.plate(h1n, 'louver', h1n.u(15.4), 2.3, 1.7, 0.9)
    this.plate(h1n, 'door', h1n.u(11.2), 0, 1.5, 2.15, tone.slate)
    this.paint(h1n, 'port', h1n.u(7.2), 0.95, 3.4, 1.0, tone.slate, 0.85)
    this.pipes(h1n, 0.3, h1n.width - 0.3, 3.3, [tone.orange])
    this.lamp(h1n, h1n.u(11.2), 2.85)

    // Hall 2: harbour control and stores, blue identity.
    const h2e = this.face('H2', 'e')
    const h2w = this.face('H2', 'w')
    const h2s = this.face('H2', 's')
    const h2n = this.face('H2', 'n')
    for (const z of [2.2, 11.4]) this.plate(h2e, 'window', h2e.u(z), 2.5, 2.4, 0.8)
    this.plate(h2e, 'shutter', h2e.u(6.8), 0, 3.2, 2.6, tone.aqua)
    this.hazard(h2e, h2e.u(6.8) - 1.6, h2e.u(6.8) + 1.6, 0.02, 0.24, tone.yellow, 0.005)
    this.plate(h2e, 'overhead', h2e.u(3.5), 1.3, 1.05, 0.72)
    this.paint(h2e, 'n2', h2e.u(10.4), 0.95, 1.05, 1.3, tone.slate, 0.9)
    this.plate(h2e, 'louver', h2e.u(13.6), 0.7, 1.2, 0.8)
    for (const z of [4.2, 9.4]) this.lamp(h2e, h2e.u(z), 3.1)

    this.plate(h2w, 'shutter', h2w.u(8), 0, 3.4, 2.75, tone.white)
    this.hazard(h2w, h2w.u(8) - 1.7, h2w.u(8) + 1.7, 0.02, 0.24, tone.yellow, 0.005)
    this.paint(h2w, 'n4', h2w.u(4.8), 1.1, 1.1, 1.4, tone.blue, 0.92)
    this.plate(h2w, 'door', h2w.u(12.4), 0, 1.5, 2.15, tone.blue)
    this.plate(h2w, 'louver', h2w.u(1), 1.5, 1.7, 0.95)
    this.pipes(h2w, 0.4, h2w.width - 0.4, 3.12, [tone.aqua, tone.steel])
    for (const z of [2.6, 10.6, 14.8]) this.lamp(h2w, h2w.u(z), 2.82)

    this.plate(h2s, 'shutter', h2s.u(-7.2), 0, 3.4, 2.75, tone.aqua)
    this.hazard(h2s, h2s.u(-7.2) - 1.7, h2s.u(-7.2) + 1.7, 0.02, 0.24, tone.yellow, 0.005)
    this.plate(h2s, 'door', h2s.u(-13.6), 0, 1.5, 2.15, tone.blue)
    this.plate(h2s, 'gateB', h2s.u(-15.9), 2.62, 3.2, 0.7)
    this.paint(h2s, 'letterB', h2s.u(-16.2), 0.75, 1.35, 1.6, tone.blue, 0.95)
    for (const x of [-4.8, -9.6, -13.6]) this.lamp(h2s, h2s.u(x), 2.95)

    this.plate(h2n, 'louver', h2n.u(-7), 2.3, 1.7, 0.9)
    this.plate(h2n, 'window', h2n.u(-15), 2.3, 2.4, 0.8)
    this.plate(h2n, 'cabinet', h2n.u(-12), 0.3, 1, 1.5, '#c9d3d2')
    this.paint(h2n, 'port', h2n.u(-7.2), 0.95, 3.4, 1.0, tone.blue, 0.8)
    this.pipes(h2n, 0.3, h2n.width - 0.3, 3.3, [tone.steel])

    // Hall 3 / 4: clad machinery halls beside the sites.
    for (const [id, accent, site, mirror] of [['H3', tone.orange, 'letterA', 1], ['H4', tone.blue, 'letterB', -1]] as const) {
      const inner = this.face(id, mirror > 0 ? 'w' : 'e')
      const siteFace = this.face(id, mirror > 0 ? 'e' : 'w')
      const south = this.face(id, 's')
      const north = this.face(id, 'n')
      this.plate(siteFace, 'shutter', siteFace.u(-13.2), 0, 3.2, 2.6, tone.white)
      this.hazard(siteFace, siteFace.u(-13.2) - 1.6, siteFace.u(-13.2) + 1.6, 0.02, 0.24, tone.yellow, 0.005)
      this.stripe(siteFace, 0, siteFace.width, 2.78, 3.02, accent, 0.95, 0.004)
      this.paint(siteFace, site, siteFace.u(-9.4), 1.05, 1.35, 1.6, tone.white, 0.95, 0.008)
      this.plate(siteFace, 'cabinet', siteFace.u(-17.2), 0.25, 1, 1.5, '#d5dbd8')
      for (const z of [-15.8, -10.6]) this.lamp(siteFace, siteFace.u(z), 3.12)
      this.plate(inner, 'door', inner.u(-8.4), 0, 1.5, 2.15, mirror > 0 ? tone.white : accent)
      this.plate(inner, 'louver', inner.u(-11.2), 1.35, 1.7, 0.95)
      this.plate(inner, 'louver', inner.u(-16.4), 1.35, 1.7, 0.95)
      this.stripe(inner, 0, inner.width, 2.78, 2.94, accent, 0.9, 0.004)
      this.pipes(inner, 0.4, inner.width - 0.4, 3.12, [tone.cream])
      this.stripe(south, 0, south.width, 2.78, 2.94, accent, 0.9, 0.004)
      this.plate(south, 'louver', south.u(6.4 * mirror), 1.3, 1.7, 0.95)
      this.plate(south, 'gate' + site.slice(-1) as Cell, south.u(12 * mirror), 2.0, 3, 0.66)
      this.stripe(north, 0, north.width, 2.78, 2.94, accent, 0.9, 0.004)
      this.plate(north, 'shutter', north.u(6.4 * mirror), 0, 3, 2.5, tone.white)
      this.plate(north, 'safety', north.u(9.6 * mirror), 1.4, 1.1, 0.76)
      this.lamp(north, north.u(9.6 * mirror), 3.12)
      for (const face of [inner, siteFace, south, north]) for (const start of [true, false]) this.corner(face, start)
    }
    for (const face of [h1w, h1e, h1s, h1n, h2w, h2e, h2s, h2n]) for (const start of [true, false]) this.corner(face, start)
  }

  private gates() {
    const lobby = this.face('LOBW', 's')
    this.plate(lobby, 'wayfind', lobby.width / 2, 0.75, 3.85, 2.5)
    this.lamp(lobby, 1.2, 3.42)
    this.lamp(lobby, 3.8, 3.42)
    const lobbyNorth = this.face('LOBW', 'n')
    this.paint(lobbyNorth, 'berth', 2.5, 1.5, 4.2, 1.05, tone.slate, 0.9)
    this.hazard(lobbyNorth, 0, 5, 0.32, 0.56)
    for (const side of ['w'] as const) this.hazard(this.face('LOBW', side), 0, 1, 0.32, 0.56)

    const opening = this.map.shutters?.find((s) => s.id === 'GA')
    const portal = this.map.shutters?.some((s) => s.id === 'ARCH')
    for (const side of ['n', 's'] as const) {
      const gate = this.face('GA', side)
      if (opening) {
        // Retain the original roll-up door's pitch and sill below and above the insert.
        const [u, v, U, V] = this.atlas.shutter
        const at = (y: number) => V - (V - v) * y / 2.6
        for (const [a, b] of [[0, opening.min[1] - frameWidth], [opening.max[1] + frameWidth, 2.6]]) {
          this.fixtures.panel(gate, 0.85, 4.15, a, b, { color: tone.slate, rect: [u, at(b), U, at(a)], out: 0.002 })
        }
        for (const u of [0.79, 4.15]) this.trim.mount(gate, u, u + 0.06, 0, 2.6, 0, 0.032, { color: tone.steelDark, bevel: 0.008 })
        this.trim.mount(gate, 0.79, 4.21, 2.6, 2.66, 0, 0.032, { color: tone.steelDark, bevel: 0.008 })
      } else this.plate(gate, 'shutter', 2.5, 0, 3.3, 2.6, tone.slate)
      this.hazard(gate, 0.85, 4.15, 0.02, 0.24, tone.yellow, 0.005)
      this.plate(gate, 'gateA', 2.5, 2.86, 3.2, 0.62)
      const arch = this.face('ARCH', side)
      this.plate(arch, 'restrict', 1.1, portal ? 2.86 : 1.35, portal ? 0.9 : 1.05, portal ? 0.62 : 0.72)
      if (portal) this.paint(arch, 'n7', 3, 2.82, 0.56, 0.7, tone.slate, 0.9)
      else this.paint(arch, 'n7', 3, 0.95, 1.05, 1.3, tone.slate, 0.9)
      this.stripe(arch, 0, arch.width, 2.6, 2.76, tone.slate, 0.9)
      this.hazard(arch, 0, arch.width, 0.32, 0.56)
    }
    for (const [id, side] of [['GA', 'e'], ['ARCH', 'e']] as const) {
      const face = this.face(id, side)
      for (const start of [true, false]) this.corner(face, start)
      this.hazard(face, 0.13, 0.87, 0.35, 0.6)
      this.hazard(face, 0.13, 0.87, 1.5, 1.75)
    }
    for (const id of ['P2', 'P3']) {
      for (const side of ['e', 'w'] as const) {
        const face = this.face(id, side)
        this.plate(face, 'louver', 1.25, 2.1, 1.7, 0.95)
        this.plate(face, 'cabinet', 1.25, 0.3, 1, 1.45, '#d5dbd8')
        this.hazard(face, 0, face.width, 0.02, 0.24)
      }
      const face = this.face(id, id === 'P2' ? 's' : 'n')
      this.plate(face, 'voltage', 1, 1.3, 0.55, 0.72)
      this.hazard(face, 0, 2, 0.02, 0.24)
      this.pipes(face, 0.15, 1.85, 2.95, [id === 'P2' ? tone.orange : tone.blue])
    }

    // Outer sea wall. Every lane ends on a clear graphic field instead of blank concrete.
    const south = this.face('OUT_S', 'n')
    this.paint(south, 'mural', south.u(0), 1.35, 9.6, 2.7, tone.slate, 0.95)
    for (const x of [-10, 10]) this.plate(south, 'shutter', south.u(x), 0, 3.6, 2.9, x < 0 ? tone.aqua : tone.white)
    for (const [x, cell, color] of [[-20, 'letterB', tone.blue], [20, 'letterA', tone.orange]] as const) {
      // Warm fields stay off eye level: red opponents must separate from every backdrop.
      this.stripe(south, south.u(x) - 3.6, south.u(x) + 3.6, 1.25, 3.4, x > 0 ? tone.slateDark : color, 0.92)
      this.paint(south, cell, south.u(x), 1.42, 1.55, 1.82, x > 0 ? color : tone.white, 1, 0.008)
      this.paint(south, 'port', south.u(x) + 2.3, 1.7, 2.2, 0.66, tone.white, 0.9, 0.008)
    }
    const north = this.face('OUT_N', 's')
    this.paint(north, 'berth', north.u(0), 1.25, 9.4, 2.35, tone.slate, 0.95)
    for (const [x, cell, color] of [[-19.4, 'letterB', tone.blue], [18.6, 'letterA', tone.orange]] as const) {
      this.stripe(north, north.u(x) - 4.4, north.u(x) + 4.4, 1.05, 3.5, x > 0 ? tone.slateDark : color, 0.92)
      this.paint(north, cell, north.u(x) - 2.4, 1.28, 1.7, 2, x > 0 ? color : tone.white, 1, 0.008)
      this.paint(north, 'port', north.u(x) + 1.2, 1.65, 4.2, 1.25, tone.white, 0.95, 0.008)
    }
    for (const x of [-12.6, 12.4]) this.plate(north, 'door', north.u(x), 0, 1.6, 2.3, tone.slate)
    for (const [id, side, color, cell, sign] of [['OUT_E', 'w', tone.orange, 'letterA', 'gateA'], ['OUT_W', 'e', tone.blue, 'letterB', 'gateB']] as const) {
      const wall = this.face(id, side)
      const u = (z: number) => wall.u(z)
      const span = (z0: number, z1: number, y0: number, y1: number, tint: string) =>
        this.stripe(wall, Math.min(u(z0), u(z1)), Math.max(u(z0), u(z1)), y0, y1, tint, 0.92)
      span(-24, 24, 3.52, 3.86, color)
      span(-24, 24, 3.38, 3.46, tone.slateDark)
      this.stripe(wall, u(-13) - 4.8, u(-13) + 4.8, 1.0, 3.2, tone.slateDark, 0.9)
      this.paint(wall, cell, u(-13), 1.15, 1.6, 1.9, tone.white, 1, 0.008)
      this.paint(wall, 'port', u(-13) + 2.9, 1.65, 3.2, 0.95, tone.white, 0.9, 0.008)
      this.paint(wall, 'code', u(-13) - 2.9, 1.6, 2.5, 1.1, tone.white, 0.85, 0.008)
      this.plate(wall, sign, u(-3.8), 2.25, 3, 0.66)
      for (const [z, n] of [[19, 'n5'], [-21, 'n6']] as const) this.paint(wall, n, u(z), 1.2, 1.3, 1.6, color, 0.92)
      if (id === 'OUT_E') {
        for (const z of [8.6, 1.2]) this.plate(wall, 'cabinet', u(z), 0.35, 1, 1.5, '#d5dbd8')
        this.paint(wall, 'mural', u(5), 1.25, 5.2, 1.46, tone.slate, 0.9)
        this.plate(wall, 'overhead', u(15), 1.4, 1.25, 0.86)
      } else {
        this.plate(wall, 'overhead', u(15), 1.4, 1.25, 0.86)
        this.plate(wall, 'louver', u(-0.4), 1.4, 1.7, 0.95)
      }
      for (const z of [21.4, 13.4, -7, -18.4]) this.lamp(wall, u(z), 3.98)
      this.pipes(wall, 0.4, wall.width - 0.4, 4.2, [tone.steel])
    }
    for (const wall of [south, north]) this.pipes(wall, 0.4, wall.width - 0.4, 4.2, [tone.steel])
  }

  // ---- cover --------------------------------------------------------------------------------

  private container(min: Vec3, max: Vec3, color: string, frame: string, long: 'x' | 'z', ground: boolean, detailed = true) {
    const bar = 0.1
    const inset = 0.012
    const shade = ground ? undefined : 1
    for (const side of sides) {
      const face = new Face(min, max, side)
      const height = max[1] - min[1]
      const end = long === 'x' ? side === 'e' || side === 'w' : side === 'n' || side === 's'
      if (end && detailed) {
        this.fixtures.panel(face, bar, face.width - bar, bar, height - bar, { color, rect: this.atlas.container, out: -inset, ao: undefined, shade: 0.96 })
      } else {
        this.ribs.panel(face, bar, face.width - bar, bar, height - bar,
          { color, tile: [2, 4], out: -inset, ao: shade ? undefined : this.ao, step: 0.8 })
      }
      const paint = { color: frame, bevel: 0.014, ground }
      this.steel.mount(face, 0, face.width, 0, bar, -0.05, 0.004, paint)
      this.steel.mount(face, 0, face.width, height - bar, height, -0.05, 0.004, paint)
      for (const u of [0, face.width - bar]) this.steel.mount(face, u, u + bar, bar, height - bar, -0.05, 0.004, paint)
      // Cast corner fittings with their oval lock slots.
      for (const u of [0, face.width - 0.17]) for (const y of [0, height - 0.13]) {
        this.trim.mount(face, u, u + 0.17, y, y + 0.13, -0.05, 0.02, { color: tone.steel, bevel: 0.012 })
        this.trim.mount(face, u + 0.05, u + 0.12, y + 0.045, y + 0.085, 0, 0.022, { color: tone.ink, bevel: 0 })
      }
    }
    this.steel.box([min[0] + 0.04, max[1] - 0.05, min[2] + 0.04], [max[0] - 0.04, max[1] - 0.004, max[2] - 0.04], { color, bevel: 0.01, shade: 0.95 })
  }

  private crate(solid: Solid, color: string, accent: string) {
    const { min, max } = solid
    this.steel.box([min[0] + 0.012, 0.09, min[2] + 0.012], [max[0] - 0.012, max[1], max[2] - 0.012], { color, bevel: 0.035 })
    this.steel.box([min[0] + 0.006, 0, min[2] + 0.006], [max[0] - 0.006, 0.1, max[2] - 0.006], { color: tone.steelDark, bevel: 0 })
    for (const side of sides) {
      const face = new Face(min, max, side)
      const w = face.width
      const h = max[1]
      this.fixtures.panel(face, 0.07, w - 0.07, 0.15, h - 0.05, { color, rect: this.atlas.crate, out: -0.008 })
      for (const u of [0, w - 0.14]) {
        this.trim.mount(face, u, u + 0.14, 0.02, 0.34, -0.04, 0.012, { color: tone.yellow, bevel: 0.01, ground: true })
        this.trim.mount(face, u, u + 0.14, h - 0.24, h + 0.004, -0.04, 0.012, { color: tone.yellow, bevel: 0.01 })
      }
      for (const u of [w * 0.3, w * 0.7]) this.trim.mount(face, u - 0.12, u + 0.12, 0, 0.1, -0.05, 0.005, { color: tone.ink, bevel: 0.01 })
      this.paint(face, side === 'n' || side === 's' ? 'stencil' : 'code', w / 2, 0.46, w * 0.42, w * (side === 'n' || side === 's' ? 0.29 : 0.19), tone.slateDark, 0.9)
      this.stripe(face, 0.14, w - 0.14, h - 0.12, h - 0.07, accent, 0.95)
    }
    // Lid pressings.
    this.trim.box([min[0] + 0.22, max[1] - 0.01, min[2] + 0.22], [max[0] - 0.22, max[1] + 0.012, max[2] - 0.22], { color, shade: 0.8, bevel: 0.012 })
    this.marks.ground(this.atlas.load, (min[0] + max[0]) / 2, (min[2] + max[2]) / 2, 0.8, 0.4, { color: tone.slateDark, alpha: 0.85 }, 0, max[1] + 0.016)
  }

  private ballast(solid: Solid, accent: string) {
    const { min, max } = solid
    this.floor.box([...min], [...max], { color: tone.concrete, shade: 0.86, bevel: 0.05, uv: 4.4, shift: [0.03 - min[0] / 4.4, 0.03 - min[2] / 4.4], ground: true, edge: 1.08 })
    for (const side of sides) {
      const face = new Face(min, max, side)
      this.hazard(face, 0.05, face.width - 0.05, max[1] - 0.24, max[1] - 0.06)
      this.stripe(face, 0.05, face.width - 0.05, max[1] - 0.32, max[1] - 0.27, accent, 0.95)
      this.paint(face, 'load', face.width / 2, 0.2, 0.9, 0.44, tone.slateDark, 0.85)
      this.marks.panel(face, 0, face.width, 0, 0.35, { color: '#4f463b', alpha: 0.34, rect: this.atlas.grad, out: 0.004 })
    }
    const x = (min[0] + max[0]) / 2
    const z = (min[2] + max[2]) / 2
    for (const [dx, dz] of [[-0.45, -0.4], [0.45, 0.4]]) {
      this.trim.box([x + dx - 0.12, max[1] - 0.01, z + dz - 0.12], [x + dx + 0.12, max[1] + 0.006, z + dz + 0.12], { color: tone.ink, bevel: 0 })
      this.trim.box([x + dx - 0.08, max[1], z + dz - 0.02], [x + dx + 0.08, max[1] + 0.02, z + dz + 0.02], { color: tone.steel, bevel: 0.008 })
    }
  }

  private cover() {
    for (const solid of this.map.solids) {
      const { id, min, max } = solid
      const height = max[1] - min[1]
      if (height >= 3) continue
      const accent = min[0] > 4 ? tone.orange : max[0] < -4 ? tone.blue : tone.slate
      if (id === 'WIN') this.sill(solid)
      else if (height > 2) {
        const body = id === 'A_BOX' ? tone.cream : id === 'B_BOX' ? tone.slate : tone.cream
        this.container(min, max, body, accent, id === 'B_BOX2' ? 'x' : 'z', true)
        for (const side of id === 'B_BOX2' ? ['n', 's'] as const : ['e', 'w'] as const) {
          const face = new Face(min, max, side)
          const ink = body === tone.cream ? tone.slateDark : tone.white
          this.paint(face, 'code', 1.22, 1.52, 1.1, 0.5, ink, 0.92, 0.003)
          this.paint(face, id[0] === 'A' ? 'letterA' : 'letterB', 0.52, 0.55, 0.7, 0.82, accent, 0.95, 0.003)
          this.hazard(face, 0.1, 1.9, 0.11, 0.26, tone.yellow, 0.003)
        }
      } else if (height > 1.2) this.crate(solid, id === 'SHORT_CRATE' || id === 'MID_CRATE' ? '#d9ddd6' : id.startsWith('B') || id === 'LOBBY_W' ? '#bcd0cd' : '#e9dfc8', accent)
      else this.ballast(solid, accent)
    }

    // T1: four long-stay freight containers form the tunnel's inner wall.
    const { min, max } = this.solid.T1
    const middle = (min[0] + max[0]) / 2
    for (const [x0, x1, y0, y1, color, frame] of [
      [min[0], middle, 0, 2, tone.slate, tone.slateDark], [middle, max[0], 0, 2, tone.cream, tone.concreteDark],
      [min[0], middle, 2, 4, tone.cream, tone.concreteDark], [middle, max[0], 2, 4, tone.aqua, tone.aquaDark],
    ] as const) this.container([x0, y0, min[2]], [x1, y1, max[2]], color, frame, 'z', y0 === 0)
    const tunnel = this.face('T1', 'e')
    this.paint(tunnel, 'code', 2, 0.95, 1.7, 0.76, tone.slateDark, 0.85, 0.002)
    this.paint(tunnel, 'mural', 6.4, 2.45, 4.4, 1.24, tone.white, 0.92, 0.002)
    this.paint(tunnel, 'letterB', 8.6, 0.42, 1.0, 1.18, tone.blue, 0.95, 0.002)
    this.hazard(tunnel, 0.1, 9.9, 0.1, 0.26, tone.yellow, 0.006)
    for (const side of ['n', 's'] as const) {
      const face = this.face('T1', side)
      this.hazard(face, 0, 4, 0.02, 0.1, tone.yellow, 0.006)
    }

    // P1: the switchgear kiosk that anchors the center lane.
    const kiosk = this.solid.P1
    this.steel.box([kiosk.min[0], 0, kiosk.min[2]], [kiosk.max[0], 3, kiosk.max[2]], { color: tone.slate, bevel: 0.03, ground: true })
    this.trim.box([kiosk.min[0] - 0.09, 2.86, kiosk.min[2] - 0.09], [kiosk.max[0] + 0.09, 3.04, kiosk.max[2] + 0.09], { color: tone.cream, bevel: 0.03 })
    for (const side of sides) {
      const face = this.face('P1', side)
      const wide = face.width > 1.6
      this.trim.mount(face, 0, face.width, 0, 0.3, -0.05, 0.004, { color: tone.concreteDark, bevel: 0.012, ground: true })
      this.hazard(face, 0.02, face.width - 0.02, 0.05, 0.25, tone.yellow, 0.007)
      this.plate(face, 'cabinet', face.width / 2, 0.42, wide ? 1.4 : 1.15, 1.75, tone.white, tone.slateDark, 0.002)
      this.plate(face, wide ? 'port' : 'voltage', face.width / 2, 2.27, wide ? 1.4 : 0.38, 0.46, wide ? tone.slate : tone.white, tone.slateDark, 0.002)
      if (wide) this.stripe(face, face.width / 2 - 0.7, face.width / 2 + 0.7, 2.27, 2.73, tone.slateDark, 1, 0.004)
      if (wide) this.paint(face, 'port', face.width / 2, 2.3, 1.3, 0.39, tone.white, 1, 0.006)
    }
  }

  private sill(solid: Solid) {
    const { min, max } = solid
    for (const side of sides) {
      const face = new Face(min, max, side)
      this.concrete.panel(face, 0, face.width, 0, max[1], { color: tone.concrete, tile: [4, 4], ao: this.ao, step: 0.5 })
      if (side === 'e' || side === 'w') {
        this.hazard(face, 0.12, face.width - 0.12, 0.98, 1.2)
        this.paint(face, 'letterB', face.width / 2, 0.16, 0.6, 0.7, tone.blue, 0.92)
      }
      for (const start of [true, false]) this.corner(face, start)
    }
    this.steel.box([min[0] - 0.012, max[1] - 0.09, min[2] - 0.012], [max[0] + 0.012, max[1] + 0.004, max[2] + 0.012], { color: tone.yellow, bevel: 0.02 })
  }

  // ---- roofscape ----------------------------------------------------------------------------

  private clad(min: Vec3, max: Vec3, color: string) {
    for (const side of sides) {
      const face = new Face(min, max, side)
      this.ribs.panel(face, 0, face.width, 0, max[1] - min[1], { color, tile: [1.6, 1.6] })
    }
    this.steel.box([min[0] - 0.12, max[1], min[2] - 0.12], [max[0] + 0.12, max[1] + 0.16, max[2] + 0.12], { color: tone.cream, bevel: 0.04 })
  }

  private unit(x: number, z: number, y: number, w: number, d: number, h: number) {
    this.steel.box([x - w / 2, y + 0.15, z - d / 2], [x + w / 2, y + h, z + d / 2], { color: tone.concreteCool, bevel: 0.04 })
    const min: Vec3 = [x - w / 2, y, z - d / 2]
    const max: Vec3 = [x + w / 2, y + h, z + d / 2]
    for (const side of sides) {
      const face = new Face(min, max, side)
      this.fixtures.panel(face, 0.12, face.width - 0.12, 0.3, h - 0.15, { color: tone.white, rect: this.atlas.louver, out: 0.01 })
    }
    this.trim.tube([x, y + h, z], [x, y + h + 0.12, z], Math.min(w, d) * 0.34, tone.steelDark, 14, true)
  }

  private halls() {
    // Guard rails crown every reachable-looking roof edge.
    for (const id of ['H1', 'H2', 'H3', 'H4']) {
      const { min: [x, , z], max: [X, y, Z] } = this.solid[id]
      const i = 0.22
      const c: Vec3[] = [[x + i, y, z + i], [X - i, y, z + i], [X - i, y, Z - i], [x + i, y, Z - i]]
      c.forEach((from, k) => this.rail(from, c[(k + 1) % 4], id === 'H1' || id === 'H2' ? tone.white : tone.yellow))
    }

    // Hall 1: sawtooth daylight roof.
    this.clad([6.2, 4, 0], [16.4, 5.5, 14.2], tone.slate)
    for (let i = 0; i < 4; i++) {
      const z0 = 0.2 + i * 3.45
      const z1 = z0 + 3.4
      const [x0, x1, low, high] = [6.3, 16.3, 5.66, 7.15]
      const slope = Math.hypot(z1 - z0, high - low)
      const n: Vec3 = [0, (z1 - z0) / slope, (high - low) / slope]
      this.steel.oriented([[x0, high, z0], [x1, high, z0], [x1, low, z1], [x0, low, z1]], n, tone.cream)
      const lights = new Face([x0, low, z0], [x1, high, z1], 'n')
      for (let k = 0; k < 4; k++) this.fixtures.panel(lights, k * 2.5, k * 2.5 + 2.5, 0.1, 1.45, { color: tone.white, rect: this.atlas.window })
      for (const x of [x0, x1]) {
        const s = x === x0 ? -1 : 1
        const ids = ([[x, low, z0], [x, high, z0], [x, low, z1]] as Vec3[]).map((p) => this.steel.vertex(p, [s, 0, 0], 0, 0, linear(tone.white)))
        this.steel.triangle(ids[0], ids[s > 0 ? 1 : 2], ids[s > 0 ? 2 : 1])
      }
      this.steel.beam([x0 - 0.1, high + 0.04, z0], [x1 + 0.1, high + 0.04, z0], 0.16, tone.orange)
    }
    this.unit(5.2, 3, 4, 1.1, 1.8, 1.2)
    this.unit(17.2, 9, 4, 1, 2, 1.1)

    // Hall 2: control house and the harbour tower, the map's west landmark.
    this.clad([-16.4, 4, 5.2], [-6, 7, 14.2], tone.white)
    const house = [[-16.4, 4, 5.2], [-6, 7, 14.2]] as [Vec3, Vec3]
    for (const side of sides) {
      const face = new Face(house[0], house[1], side)
      const panes = Math.floor(face.width / 3)
      for (let i = 0; i < panes; i++) {
        const u = face.width / panes * (i + 0.5)
        this.plate(face, 'window', u, 1.2, 2.7, 0.95, tone.white, tone.slateDark)
      }
      this.stripe(face, 0, face.width, 2.5, 2.8, tone.blue, 1, 0.03)
    }
    this.unit(-13.6, 9.6, 7.16, 2, 2, 1.2)
    this.unit(-9, 11, 7.16, 2.6, 1.6, 1)
    this.tower(-10.6, 1.4)

    // Hall 3: process tanks with rolling ladders.
    for (const [x, z, r, h, color, band] of [[6.7, -9, 1.9, 5.2, tone.cream, tone.orange], [11, -9.2, 1.9, 6.6, tone.white, tone.orange], [8.4, -14.4, 2.4, 4.4, tone.aqua, tone.white]] as const) {
      this.steel.tube([x, 4, z], [x, 4 + h, z], r, color, 28)
      this.steel.tube([x, 4 + h, z], [x, 4 + h + 0.6, z], r, color, 28, true, r * 0.3)
      this.trim.tube([x, 4 + h * 0.66, z], [x, 4 + h * 0.66 + 0.5, z], r + 0.015, band, 28)
      for (const y of [0.02, h * 0.33, h - 0.06]) this.trim.tube([x, 4 + y, z], [x, 4 + y + 0.1, z], r + 0.05, tone.steel, 28)
      for (let i = 0; i < 16; i++) {
        const [a, b] = [i / 16 * 6.283, (i + 1) / 16 * 6.283]
        const at = (t: number, y: number): Vec3 => [x + Math.cos(t) * (r - 0.08), 4 + h + y, z + Math.sin(t) * (r - 0.08)]
        this.trim.tube(at(a, 0), at(a, 0.9), 0.025, tone.yellow, 5)
        this.trim.tube(at(a, 0.9), at(b, 0.9), 0.03, tone.yellow, 5)
      }
      for (const dx of [-0.22, 0.22]) this.trim.tube([x + dx, 4, z + r + 0.16], [x + dx, 4 + h + 0.9, z + r + 0.16], 0.03, tone.yellow, 5)
      for (let y = 0.3; y < h + 0.8; y += 0.4) this.trim.tube([x - 0.22, 4 + y, z + r + 0.16], [x + 0.22, 4 + y, z + r + 0.16], 0.02, tone.yellow, 4)
    }
    for (const [i, color] of [tone.steel, tone.orange, tone.aqua].entries()) {
      const x = 12.6 + i * 0.32
      this.steel.tube([x, 4.4 + i * 0.05, -18.5], [x, 4.4 + i * 0.05, -6.6], 0.11, color, 8, true)
    }

    // Hall 4: rooftop box store and air handling.
    this.container([-12.9, 4.1, -17.8], [-10.4, 6.7, -11.2], tone.slate, tone.slateDark, 'z', false)
    this.container([-10.2, 4.1, -17.8], [-7.7, 6.7, -11.2], tone.cream, tone.concreteDark, 'z', false)
    this.container([-11.6, 6.71, -17.7], [-9.1, 9.31, -11.3], tone.blue, tone.blueDark, 'z', false)
    const high = new Face([-11.6, 6.71, -17.7], [-9.1, 9.31, -11.3], 'e')
    this.paint(high, 'mural', 3.3, 0.7, 4.6, 1.3, tone.white, 1, 0.002)
    this.unit(-6, -9, 4, 1.8, 2.6, 1.5)
    this.unit(-11.5, -8.2, 4, 2.6, 1.8, 1.3)
  }

  private tower(x: number, z: number) {
    const shaft: [Vec3, Vec3] = [[x - 1.5, 4, z - 1.5], [x + 1.5, 13.4, z + 1.5]]
    for (const side of sides) {
      const face = new Face(...shaft, side)
      this.concrete.panel(face, 0, 3, 0, 9.4, { color: tone.concrete, tile: [4, 4] })
      this.stripe(face, 0, 3, 7.6, 8.5, tone.blue, 1)
      this.fixtures.panel(face, 1.1, 1.9, 1.4, 7, { color: tone.slate, rect: this.atlas.window, out: 0.02 })
      for (const u of [0.95, 1.9]) this.trim.mount(face, u, u + 0.15, 1.2, 7.2, 0, 0.07, { color: tone.white, bevel: 0.02 })
    }
    this.steel.box([x - 2.6, 13.3, z - 2.6], [x + 2.6, 13.75, z + 2.6], { color: tone.cream, bevel: 0.1 })
    const cab: [Vec3, Vec3] = [[x - 2.2, 13.75, z - 2.2], [x + 2.2, 15.9, z + 2.2]]
    for (const side of sides) {
      const face = new Face(...cab, side)
      this.fixtures.panel(face, 0, face.width, 0.1, 2.15, { color: tone.white, rect: this.atlas.tower })
      this.steel.mount(face, 0, face.width, 0, 0.45, -0.1, 0.05, { color: tone.white, bevel: 0.03 })
      for (const u of [0, 2.13, 4.26]) this.trim.mount(face, u, u + 0.14, 0.4, 2.15, -0.02, 0.06, { color: tone.white, bevel: 0.02 })
    }
    this.steel.box([x - 2.7, 15.9, z - 2.7], [x + 2.7, 16.25, z + 2.7], { color: tone.blue, bevel: 0.1 })
    this.steel.box([x - 1.5, 16.2, z - 1.5], [x + 1.5, 17, z + 1.5], { color: tone.white, bevel: 0.08 })
    const edge: Vec3[] = [[x - 2.5, 13.75, z - 2.5], [x + 2.5, 13.75, z - 2.5], [x + 2.5, 13.75, z + 2.5], [x - 2.5, 13.75, z + 2.5]]
    edge.forEach((from, i) => this.rail(from, edge[(i + 1) % 4], tone.white))
    this.steel.tube([x, 17, z], [x, 23, z], 0.12, tone.white, 8, true, 0.05)
    for (let y = 18; y < 23; y += 1.6) this.trim.tube([x, y, z], [x, y + 0.8, z], 0.14, tone.vermilion, 8, true, 0.12)
    for (const y of [18.6, 20.4]) this.trim.beam([x - 1.1, y, z], [x + 1.1, y, z], 0.07, tone.steel)
    this.trim.beam([x - 0.9, 17.7, z + 1.1], [x + 1.3, 17.7, z + 1.1], 0.16, tone.white, 0.3)
  }

  // ---- lane crossings -----------------------------------------------------------------------

  private truss(from: Vec3, to: Vec3, height: number, width: number, color: string) {
    const length = Math.hypot(to[0] - from[0], to[2] - from[2])
    const ux = (to[0] - from[0]) / length
    const uz = (to[2] - from[2]) / length
    const bays = Math.max(2, Math.round(length / height))
    const at = (t: number, y: number, s: number): Vec3 => [from[0] + ux * length * t - uz * s * width / 2, from[1] + y, from[2] + uz * length * t + ux * s * width / 2]
    for (const s of [-1, 1]) {
      for (const y of [0, height]) this.steel.beam(at(0, y, s), at(1, y, s), 0.12, color)
      for (let i = 0; i <= bays; i++) {
        this.trim.beam(at(i / bays, 0, s), at(i / bays, height, s), 0.07, color)
        if (i < bays) this.trim.beam(at(i / bays, i & 1 ? height : 0, s), at((i + 1) / bays, i & 1 ? 0 : height, s), 0.06, color)
      }
    }
    for (let i = 0; i <= bays; i++) for (const y of [0, height]) this.trim.beam(at(i / bays, y, -1), at(i / bays, y, 1), 0.07, color)
  }

  private overhead() {
    // Pipe bridge over the center lane.
    this.truss([-6, clearance + 0.1, 9.6], [6.2, clearance + 0.1, 9.6], 1, 1.1, tone.white)
    for (const [i, color] of [tone.aqua, tone.yellow, tone.steel].entries()) {
      this.steel.tube([-6, clearance + 0.34, 9.28 + i * 0.32], [6.2, clearance + 0.34, 9.28 + i * 0.32], 0.12, color, 10)
    }
    const bridge = new Face([-2.6, clearance + 0.15, 9], [2.6, clearance + 1.05, 10.2], 's')
    this.plate(bridge, 'arch', 2.6, 0.04, 4, 0.86, tone.white, tone.slateDark, 0.03)
    this.plate(new Face([-2.6, clearance + 0.15, 9], [2.6, clearance + 1.05, 10.2], 'n'), 'arch', 2.6, 0.04, 4, 0.86, tone.white, tone.slateDark, 0.03)
    for (const x of [-5.4, 5.4]) for (const z of [9.05, 10.15]) this.steel.beam([x, 4, z], [x, clearance + 0.1, z], 0.14, tone.slateDark)

    // North portal, gate A header and the connector pipe crossing.
    for (const x of [-3.4, 0.1, 4.6]) this.steel.beam([x, 4, -13.5], [x, clearance, -13.5], 0.28, tone.slateDark)
    this.steel.box([-3.9, clearance, -13.85], [5, clearance + 0.7, -13.15], { color: tone.cream, bevel: 0.04 })
    for (const side of ['n', 's'] as const) {
      const face = new Face([-3.9, clearance, -13.85], [5, clearance + 0.7, -13.15], side)
      this.fixtures.panel(face, face.u(4.7) < face.u(1) ? face.u(4.7) : face.u(1), Math.max(face.u(4.7), face.u(1)), 0.06, 0.64, { color: tone.white, rect: this.atlas.arch, out: 0.008 })
      this.hazard(face, Math.min(face.u(-3.7), face.u(0.7)), Math.max(face.u(-3.7), face.u(0.7)), 0.2, 0.5, tone.yellow, 0.008)
    }
    for (const x of [18.6, 22.6]) this.steel.beam([x, 4, -2.5], [x, clearance, -2.5], 0.3, tone.slateDark)
    this.steel.box([18.2, clearance, -2.95], [26.6, clearance + 0.85, -2.05], { color: tone.orange, bevel: 0.05 })
    for (const side of ['n', 's'] as const) {
      const face = new Face([18.2, clearance, -2.95], [26.6, clearance + 0.85, -2.05], side)
      this.plate(face, 'gateA', face.u(24.4), 0.09, 3, 0.66, tone.white, tone.slateDark, 0.03)
      this.paint(face, 'port', face.u(20.4), 0.12, 2.1, 0.62, tone.white, 1)
    }
    for (const [x, color] of [[12.6, tone.steel], [12.92, tone.orange], [13.24, tone.aqua]] as const) {
      this.steel.tube([x, clearance + 0.2, -7], [x, clearance + 0.2, -0.6], 0.11, color, 8, true)
      this.steel.tube([x, 4, -0.7], [x, clearance + 0.3, -0.7], 0.11, color, 8, true)
      this.steel.tube([x, 4.3, -6.9], [x, clearance + 0.3, -6.9], 0.11, color, 8, true)
    }

    // B tunnel: open rafters give a rhythmic, sunlit canopy.
    for (let i = 0; i < 6; i++) {
      const z = 2.4 + i * 1.84
      this.steel.beam([-24.4, 4, z], [-24.4, clearance + 0.1, z], 0.14, tone.blueDark)
      this.steel.beam([-17.3, 4, z], [-17.3, clearance + 0.1, z], 0.14, tone.blueDark)
      this.steel.beam([-24.6, clearance + 0.2, z], [-17.1, clearance + 0.2, z], 0.16, tone.blue, 0.26)
    }
    for (const x of [-23.4, -21.6, -20.2, -18.8]) this.steel.beam([x, clearance + 0.38, 2], [x, clearance + 0.38, 12], 0.1, tone.white)
    this.steel.box([-24.6, clearance + 0.43, 2], [-22, clearance + 0.5, 12], { color: tone.aqua, bevel: 0 })
    const header = new Face([-22.3, clearance, 12], [-17.7, clearance + 0.86, 12.2], 's')
    this.steel.box([-24.7, clearance, 11.75], [-17, clearance + 0.86, 12.15], { color: tone.blue, bevel: 0.04 })
    this.plate(header, 'gateB', 2.3, 0.1, 3, 0.66, tone.white, tone.slateDark, 0.02)

    // Festoon cables with lamps over the wide lanes.
    const cable = (a: Vec3, b: Vec3, sag: number, lamps: boolean) => {
      const point = (t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t]
      for (let i = 0; i < 10; i++) this.trim.tube(point(i / 10), point((i + 1) / 10), 0.018, tone.ink, 4)
      if (lamps) for (let i = 1; i < 10; i += 2) {
        const [x, y, z] = point(i / 10)
        this.trim.tube([x, y - 0.18, z], [x, y, z], 0.13, tone.slateDark, 8, true, 0.04)
        this.trim.tube([x, y - 0.22, z], [x, y - 0.17, z], 0.09, '#fff6d8', 8, true)
      }
    }
    cable([16.8, 6.4, 5.4], [26.4, 6.6, 6.2], 0.7, true)
    cable([16.8, 6.4, 11.6], [26.4, 6.6, 12.8], 0.7, true)
    cable([-6.2, 6.6, 6], [6.4, 6.4, 4.6], 0.65, true)
    cable([-6, 6.9, 14], [26.2, 7.4, 23.4], 0.8, false)
    cable([-26.3, 7.2, 22.8], [-6.2, 7, 13.8], 0.7, false)
    cable([13.4, 6.6, -8], [26.4, 6.9, -9.4], 0.8, true)
    cable([-26.4, 6.9, -8.2], [-10, 9.2, -11], 0.8, true)
    // Kiosk mast.
    this.steel.tube([-0.15, 3, 0.75], [-0.15, 8.4, 0.75], 0.09, tone.white, 8, true, 0.06)
    for (const dx of [-0.75, 0.75]) this.flood([-0.15 + dx, 8.3, 0.75])
    this.trim.beam([-1.1, 8.25, 0.75], [0.8, 8.25, 0.75], 0.08, tone.white)
  }

  private flood(p: Vec3) {
    this.trim.box([p[0] - 0.32, p[1] - 0.02, p[2] - 0.2], [p[0] + 0.32, p[1] + 0.16, p[2] + 0.2], { color: tone.steelDark, bevel: 0.03 })
    this.fixtures.oriented([[p[0] - 0.28, p[1] - 0.03, p[2] - 0.16], [p[0] + 0.28, p[1] - 0.03, p[2] - 0.16],
      [p[0] + 0.28, p[1] - 0.03, p[2] + 0.16], [p[0] - 0.28, p[1] - 0.03, p[2] + 0.16]], [0, -1, 0], tone.white, 1.5, this.atlas.lamp)
  }

  // ---- sea wall crown -----------------------------------------------------------------------

  private perimeter() {
    for (const [a, b] of [[[-26.5, 5, -24.5], [26.5, 5, -24.5]], [[26.5, 5, -24.5], [26.5, 5, 24.5]], [[26.5, 5, 24.5], [-26.5, 5, 24.5]], [[-26.5, 5, 24.5], [-26.5, 5, -24.5]]] as [Vec3, Vec3][]) this.rail(a, b, tone.white)
    for (const [x, z, dx, dz] of [
      [-26.5, 19, 1, 0], [-26.5, -5, 1, 0], [-26.5, -19, 1, 0], [26.5, 17.5, -1, 0], [26.5, 2, -1, 0], [26.5, -17, -1, 0],
      [-13, 24.5, 0, -1], [13, 24.5, 0, -1], [-6, -24.5, 0, 1], [9, -24.5, 0, 1],
    ]) {
      this.steel.tube([x, 5, z], [x, 10.6, z], 0.12, tone.white, 8, true, 0.07)
      this.trim.box([x - 0.2, 4.98, z - 0.2], [x + 0.2, 5.3, z + 0.2], { color: tone.slateDark, bevel: 0.03 })
      this.trim.beam([x, 10.5, z], [x + dx * 1.7, 10.75, z + dz * 1.7], 0.08, tone.white)
      this.flood([x + dx * 1.7, 10.65, z + dz * 1.7])
      this.trim.tube([x, 6.6, z], [x, 7.2, z], 0.125, tone.blue, 8, false, 0.118)
    }
  }
}
