import { BufferAttribute, BufferGeometry, Color } from 'three/webgpu'
import type { MapData } from '../game/sim'
import type { Vec3 } from '../game/layout'

export type Solid = MapData['solids'][number]
export type Side = 'n' | 's' | 'e' | 'w'
export type Rect = readonly [u0: number, v0: number, u1: number, v1: number]

export const tone = {
  concrete: '#f7f0e3', concreteCool: '#e9e7df', concreteDark: '#a9a69e', floor: '#bdb9b0',
  slate: '#66839a', slateDark: '#3f5668', aqua: '#86b3a7', aquaDark: '#4f7d76',
  cream: '#f4ead4', white: '#f7f3ea', yellow: '#f0b22c', orange: '#e87430', vermilion: '#dd5a2e',
  blue: '#2f73b8', blueDark: '#24517f', steel: '#8d999f', steelDark: '#4a565e', ink: '#2b353c', glass: '#4c7890',
} as const

export function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = state + 0x6d2b79f5 >>> 0
    let t = Math.imul(state ^ state >>> 15, state | 1)
    t ^= t + Math.imul(t ^ t >>> 7, t | 61)
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

const palette = new Map<string, Vec3>()
/** Vertex colors live in the linear working space. */
export function linear(hex: string): Vec3 {
  let value = palette.get(hex)
  if (!value) palette.set(hex, value = new Color(hex).toArray() as Vec3)
  return value
}

/** Low-frequency variation that hides texture repetition on large surfaces. */
export function macro(x: number, y: number, z: number) {
  return 1 + 0.035 * Math.sin(x * 0.53 + z * 0.31 + 1.7) + 0.03 * Math.sin(z * 0.71 - x * 0.23 + y * 0.6) +
    0.02 * Math.sin(x * 1.37 + y * 0.9) * Math.sin(z * 1.21 + 0.4)
}

const aoRange = 2.6
const aoRays: Vec3[] = Array.from({ length: 24 }, (_, i) => {
  const radius = Math.sqrt((i + 0.5) / 24)
  const angle = i * 2.399963
  return [radius * Math.cos(angle), radius * Math.sin(angle), Math.sqrt(1 - radius * radius)]
})

/** Ambient occlusion from the collision volumes, evaluated once while the level is built. */
export class Occlusion {
  constructor(private readonly solids: readonly Solid[]) {}

  near(min: Vec3, max: Vec3) {
    return this.solids.filter((s) => s.min.every((v, i) => v < max[i] + aoRange && s.max[i] > min[i] - aoRange))
  }

  at(p: Vec3, n: Vec3, solids: readonly Solid[]) {
    // Normals are axis aligned, so swizzling the ray is a complete tangent basis.
    const axis = n[1] !== 0 ? 1 : n[0] !== 0 ? 0 : 2
    const sign = n[axis]
    const o: Vec3 = [p[0] + n[0] * 0.015, p[1] + n[1] * 0.015, p[2] + n[2] * 0.015]
    const d: Vec3 = [0, 0, 0]
    let blocked = 0
    for (const ray of aoRays) {
      d[axis] = ray[2] * sign
      d[(axis + 1) % 3] = ray[0]
      d[(axis + 2) % 3] = ray[1]
      let hit = d[1] < 0 ? -o[1] / d[1] : aoRange
      for (const { min, max } of solids) {
        let near = 0
        let far = hit
        for (let i = 0; i < 3 && near < far; i++) {
          const inverse = 1 / (d[i] || 1e-9)
          const a = (min[i] - o[i]) * inverse
          const b = (max[i] - o[i]) * inverse
          near = Math.max(near, Math.min(a, b))
          far = Math.min(far, Math.max(a, b))
        }
        if (near < far) hit = near
      }
      if (hit < aoRange) blocked += 1 - Math.max(0, hit) / aoRange
    }
    return 1 - 0.8 * blocked / aoRays.length
  }
}

/** A vertical face of an axis-aligned volume; u runs left to right for someone looking at it. */
export class Face {
  readonly width: number
  readonly normal: Vec3
  private readonly origin: Vec3
  private readonly along: Vec3

  constructor(min: Vec3, max: Vec3, side: Side) {
    const [x, y, z] = min
    const [X, , Z] = max
    this.width = side === 'n' || side === 's' ? X - x : Z - z
    this.origin = side === 's' ? [x, y, Z] : side === 'n' ? [X, y, z] : side === 'e' ? [X, y, Z] : [x, y, z]
    this.along = side === 's' ? [1, 0, 0] : side === 'n' ? [-1, 0, 0] : side === 'e' ? [0, 0, -1] : [0, 0, 1]
    this.normal = side === 's' ? [0, 0, 1] : side === 'n' ? [0, 0, -1] : side === 'e' ? [1, 0, 0] : [-1, 0, 0]
  }

  at(u: number, y: number, out = 0): Vec3 {
    const { origin: o, along: a, normal: n } = this
    return [o[0] + a[0] * u + n[0] * out, o[1] + y, o[2] + a[2] * u + n[2] * out]
  }

  /** Convert a face-local position to the u that crosses a given world x or z. */
  u(world: number) {
    return this.along[0] !== 0 ? (world - this.origin[0]) * this.along[0] : (world - this.origin[2]) * this.along[2]
  }
}

interface Paint { color: string; alpha?: number; shade?: number }
interface BoxPaint extends Paint { bevel?: number; edge?: number; uv?: number; shift?: [number, number]; ground?: boolean }
interface PanelPaint extends Paint { rect?: Rect; tile?: [number, number]; ao?: Occlusion; step?: number; out?: number }

/** Accumulates one static draw call. */
export class Batch {
  private readonly position: number[] = []
  private readonly normal: number[] = []
  private readonly uv: number[] = []
  private readonly color: number[] = []
  private readonly index: number[] = []

  vertex(p: Vec3, n: Vec3, u: number, v: number, c: Vec3, shade = 1, alpha = 1) {
    this.position.push(p[0], p[1], p[2])
    this.normal.push(n[0], n[1], n[2])
    this.uv.push(u, v)
    // Occluded areas keep a little more sky blue than warm sunlight.
    const cool = shade < 1 ? shade ** 0.9 : shade
    this.color.push(c[0] * shade, c[1] * (shade + cool) / 2, c[2] * cool, alpha)
    return this.position.length / 3 - 1
  }

  triangle(a: number, b: number, c: number) {
    this.index.push(a, b, c)
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3, { color, alpha = 1, shade = 1 }: Paint, [u0, v0, u1, v1]: Rect = [0, 0, 1, 1]) {
    const tint = linear(color)
    const i = this.vertex(a, n, u0, v1, tint, shade, alpha)
    this.vertex(b, n, u1, v1, tint, shade, alpha)
    this.vertex(c, n, u1, v0, tint, shade, alpha)
    this.vertex(d, n, u0, v0, tint, shade, alpha)
    this.index.push(i, i + 1, i + 2, i, i + 2, i + 3)
  }

  /** Rectangle on a face, subdivided when it carries baked occlusion. */
  panel(face: Face, u0: number, u1: number, y0: number, y1: number,
    { color, alpha = 1, shade = 1, rect, tile, ao, step = 1, out = 0 }: PanelPaint) {
    if (u1 - u0 < 0.001 || y1 - y0 < 0.001) return
    if (!ao) {
      const uv: Rect = rect ?? (tile ? [u0 / tile[0], y1 / tile[1], u1 / tile[0], y0 / tile[1]] : [0, 0, 1, 1])
      this.quad(face.at(u0, y0, out), face.at(u1, y0, out), face.at(u1, y1, out), face.at(u0, y1, out),
        face.normal, { color, alpha, shade }, uv)
      return
    }
    const tint = linear(color)
    const columns = Math.max(1, Math.ceil((u1 - u0) / step))
    const us = Array.from({ length: columns + 1 }, (_, i) => u0 + (u1 - u0) * i / columns)
    // Extra columns and rows hold crisp contact gradients at corners and at the floor.
    for (const u of [0.18, 0.5, face.width - 0.5, face.width - 0.18]) if (u > u0 + 0.05 && u < u1 - 0.05) us.push(u)
    us.sort((a, b) => a - b)
    const ys = [y0, ...[0.14, 0.45, 1, 1.8, 2.7, 3.5].filter((y) => y > y0 + 0.04 && y < y1 - 0.04), y1]
    const a = face.at(u0, y0)
    const b = face.at(u1, y1)
    const near = ao.near([Math.min(a[0], b[0]), a[1], Math.min(a[2], b[2])], [Math.max(a[0], b[0]), b[1], Math.max(a[2], b[2])])
    const [tu, tv] = tile ?? [1, 1]
    const first = this.position.length / 3
    for (const y of ys) for (const u of us) {
      const p = face.at(u, y, out)
      const light = shade * ao.at(p, face.normal, near) * macro(...p)
      this.vertex(p, face.normal, u / tu, y / tv, tint, light, alpha)
    }
    for (let row = 0; row < ys.length - 1; row++) for (let i = 0; i < us.length - 1; i++) {
      const k = first + row * us.length + i
      this.index.push(k, k + 1, k + us.length + 1, k, k + us.length + 1, k + us.length)
    }
  }

  /** Box with softly rounded, slightly sun-bleached edges. */
  box(min: Vec3, max: Vec3, { color, shade = 1, bevel = 0.02, edge = 1.12, uv = 1, shift = [0, 0], ground = false }: BoxPaint) {
    const tint = linear(color)
    const size = max.map((v, i) => v - min[i]) as Vec3
    const b = Math.min(bevel, size[0] * 0.45, size[1] * 0.45, size[2] * 0.45)
    const faces = new Map<string, number>()
    const corner = (axis: number, sx: number, sy: number, sz: number) => {
      const s = [sx, sy, sz]
      const p = s.map((sign, i) => {
        const inset = i === axis ? 0 : b
        return sign > 0 ? max[i] - inset : min[i] + inset
      }) as Vec3
      const n: Vec3 = [0, 0, 0]
      n[axis] = s[axis]
      const u = (axis === 0 ? p[2] : p[0]) / uv + shift[axis === 0 ? 1 : 0]
      const v = axis === 1 ? p[2] / uv + shift[1] : p[1] / uv + 0.03
      const low = ground && sy < 0 ? 0.66 : 1
      const under = axis === 1 && sy < 0 ? 0.8 : 1
      return this.vertex(p, n, u, v, tint, shade * low * under)
    }
    for (let axis = 0; axis < 3; axis++) for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      faces.set(axis + ',' + sx + ',' + sy + ',' + sz, corner(axis, sx, sy, sz))
    }
    const id = (axis: number, s: number[]) => faces.get(axis + ',' + s.join(','))!
    const emit = (q: number[]) => {
      // Orient against the average normal so every generated face winds outward.
      const v = (i: number, k: number) => this.position[q[i] * 3 + k]
      const e1 = [0, 1, 2].map((k) => v(1, k) - v(0, k))
      const e2 = [0, 1, 2].map((k) => v(2, k) - v(0, k))
      const cross = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
      const facing = cross.reduce((sum, value, k) => sum + value * q.reduce((all, i) => all + this.normal[i * 3 + k], 0), 0)
      const order = facing < 0 ? [...q].reverse() : q
      for (let i = 1; i < order.length - 1; i++) this.index.push(order[0], order[i], order[i + 1])
    }
    for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
      const make = (a: number, c: number) => {
        const s = [0, 0, 0]
        s[axis] = sign
        s[(axis + 1) % 3] = a
        s[(axis + 2) % 3] = c
        return id(axis, s)
      }
      emit([make(-1, -1), make(1, -1), make(1, 1), make(-1, 1)])
    }
    if (b < 0.004) return
    for (let axis = 0; axis < 3; axis++) for (const a of [-1, 1]) for (const c of [-1, 1]) {
      const p = (axis + 1) % 3
      const q = (axis + 2) % 3
      const make = (side: number, end: number) => {
        const s = [0, 0, 0]
        s[axis] = end
        s[p] = a
        s[q] = c
        return id(side, s)
      }
      emit([make(p, -1), make(q, -1), make(q, 1), make(p, 1)].map((i) => this.copy(i, edge)))
    }
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      emit([0, 1, 2].map((axis) => this.copy(id(axis, [sx, sy, sz]), edge)))
    }
  }

  private copy(i: number, shade: number) {
    this.position.push(this.position[i * 3], this.position[i * 3 + 1], this.position[i * 3 + 2])
    this.normal.push(this.normal[i * 3], this.normal[i * 3 + 1], this.normal[i * 3 + 2])
    this.uv.push(this.uv[i * 2], this.uv[i * 2 + 1])
    this.color.push(this.color[i * 4] * shade, this.color[i * 4 + 1] * shade, this.color[i * 4 + 2] * shade, 1)
    return this.position.length / 3 - 1
  }

  /** Box in face-local coordinates. */
  mount(face: Face, u0: number, u1: number, y0: number, y1: number, out0: number, out1: number, paint: BoxPaint) {
    const a = face.at(u0, y0, out0)
    const b = face.at(u1, y1, out1)
    this.box(a.map((v, i) => Math.min(v, b[i])) as Vec3, a.map((v, i) => Math.max(v, b[i])) as Vec3, paint)
  }

  /** Rectangular member between two points. */
  beam(from: Vec3, to: Vec3, width: number, color: string, height = width, shade = 1) {
    const d = to.map((v, i) => v - from[i]) as Vec3
    const length = Math.hypot(...d)
    const w: Vec3 = [d[0] / length, d[1] / length, d[2] / length]
    const flat = Math.hypot(w[0], w[2])
    const r: Vec3 = flat < 0.001 ? [1, 0, 0] : [-w[2] / flat, 0, w[0] / flat]
    const t: Vec3 = [r[1] * w[2] - r[2] * w[1], r[2] * w[0] - r[0] * w[2], r[0] * w[1] - r[1] * w[0]]
    const at = (base: Vec3, a: number, b: number) =>
      base.map((v, i) => v + r[i] * a * width / 2 + t[i] * b * height / 2) as Vec3
    for (const [n, a, b, c, e] of [[r, 1, -1, 1, 1], [r, -1, 1, -1, -1], [t, 1, 1, -1, 1], [t, -1, -1, 1, -1]] as const) {
      const normal = n.map((v) => v * (n === r ? a : b)) as Vec3
      this.oriented([at(from, a, b), at(from, c, e), at(to, c, e), at(to, a, b)], normal, color, shade)
    }
    for (const [base, sign] of [[from, -1], [to, 1]] as const) {
      this.oriented([at(base, -1, -1), at(base, 1, -1), at(base, 1, 1), at(base, -1, 1)],
        w.map((v) => v * sign) as Vec3, color, shade)
    }
  }

  oriented([a, b, c, d]: [Vec3, Vec3, Vec3, Vec3], n: Vec3, color: string, shade = 1, rect?: Rect) {
    const e = [0, 1, 2].map((i) => b[i] - a[i])
    const f = [0, 1, 2].map((i) => c[i] - a[i])
    const facing = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2]
    if (facing < 0) this.quad(a, d, c, b, n, { color, shade }, rect)
    else this.quad(a, b, c, d, n, { color, shade }, rect)
  }

  tube(from: Vec3, to: Vec3, radius: number, color: string, segments = 8, caps = false, end = radius, uv = 1) {
    const d = to.map((v, i) => v - from[i]) as Vec3
    const length = Math.hypot(...d)
    const w: Vec3 = [d[0] / length, d[1] / length, d[2] / length]
    const flat = Math.hypot(w[0], w[2])
    const r: Vec3 = flat < 0.001 ? [1, 0, 0] : [-w[2] / flat, 0, w[0] / flat]
    const t: Vec3 = [w[1] * r[2] - w[2] * r[1], w[2] * r[0] - w[0] * r[2], w[0] * r[1] - w[1] * r[0]]
    const tint = linear(color)
    const first = this.position.length / 3
    for (let i = 0; i <= segments; i++) {
      const angle = i / segments * Math.PI * 2
      const n = r.map((v, k) => v * Math.cos(angle) + t[k] * Math.sin(angle)) as Vec3
      const u = angle * radius / uv
      this.vertex(from.map((v, k) => v + n[k] * radius) as Vec3, n, u, 0, tint)
      this.vertex(to.map((v, k) => v + n[k] * end) as Vec3, n, u, length / uv, tint)
    }
    for (let i = 0; i < segments; i++) {
      const k = first + i * 2
      this.index.push(k, k + 2, k + 3, k, k + 3, k + 1)
    }
    if (!caps) return
    for (const [base, size, sign] of [[from, radius, -1], [to, end, 1]] as const) {
      const n = w.map((v) => v * sign) as Vec3
      const center = this.vertex([...base], n, 0, 0, tint)
      for (let i = 0; i <= segments; i++) {
        const angle = i / segments * Math.PI * 2
        this.vertex(base.map((v, k) => v + (r[k] * Math.cos(angle) + t[k] * Math.sin(angle)) * size) as Vec3, n, 0, 0, tint)
        if (i > 0) this.index.push(center, sign > 0 ? center + i : center + i + 1, sign > 0 ? center + i + 1 : center + i)
      }
    }
  }

  /** Horizontal rectangle; `turn` is counted in quarter turns, 0 reads upright when facing north. */
  ground(rect: Rect, x: number, z: number, width: number, depth: number, paint: Paint, turn = 0, y = 0.006) {
    const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn & 3]
    const at = (a: number, b: number): Vec3 => [x + a * width / 2 * cos + b * depth / 2 * sin, y,
      z - a * width / 2 * sin + b * depth / 2 * cos]
    this.quad(at(-1, 1), at(1, 1), at(1, -1), at(-1, -1), [0, 1, 0], paint, rect)
  }

  get triangles() { return this.index.length / 3 }

  build() {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3))
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 4))
    geometry.setIndex(new BufferAttribute(new Uint32Array(this.index), 1))
    return geometry
  }
}
