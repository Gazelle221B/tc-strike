import {
  BufferGeometry, Color, Euler, Float32BufferAttribute, Quaternion, Uint16BufferAttribute, Uint8BufferAttribute, Vector3,
} from 'three/webgpu'

// Parts are authored in millimetres. A section runs along local Y, with an optional
// offset of its centre in X/Z. Negative paint IDs reserve team-colour intensities.
export type Point = [number, number, number]
type Section = [y: number, width: number, depth: number, x?: number, z?: number]
const square = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
const up = new Vector3(0, 1, 0)
const paint = new Color()
const normal = new Vector3()
const edge = new Vector3()


export type Finish = 'auto' | 'fabric' | 'leather' | 'steel' | 'paint' | 'rubber' | 'glass' | 'light' | 'polymer' | 'tape'
// Roughness, metalness, surface family. The fourth channel is reserved for baked contact shading.
const surface = {
  fabric: [207, 0, 26], leather: [156, 0, 43], rubber: [186, 0, 60], tape: [174, 0, 80],
  polymer: [136, 9, 105], paint: [113, 59, 123], steel: [89, 158, 142],
  glass: [45, 102, 170], light: [85, 18, 200], label: [157, 0, 245],
}
const finishFor = (hex: number) => {
  if (hex < 0 || hex === orange || hex === ivory) return 'paint'
  if (hex === ink || hex === rubber) return 'rubber'
  if (hex === ice) return 'light'
  if (hex === steel || hex === silver) return 'steel'
  return 'polymer'
}
const unit = new Vector3(), slope = new Vector3()
const u0 = new Vector3(), u1 = new Vector3()
function ridge(a: Vector3, b: Vector3, c: Vector3) {
  return u0.subVectors(b, a).normalize().dot(u1.subVectors(c, b).normalize()) < 0.89
}
const glyphAxes = {
  left: [[0, 0, 1], [0, 1, 0]],
  right: [[0, 0, -1], [0, 1, 0]],
  back: [[1, 0, 0], [0, 1, 0]],
  front: [[-1, 0, 0], [0, 1, 0]],
  top: [[1, 0, 0], [0, 0, -1]],
} as const

type Cell = { lo: Vector3; hi: Vector3; start: number; end: number; joint: number }

export class Forge {
  private positions: number[] = []
  private normals: number[] = []
  private colors: number[] = []
  private indices: number[] = []
  private joints: number[] = []
  private weights: number[] = []
  private tints: number[] = []
  private texcoords: number[] = []
  private surfaces: number[] = []
  private edges: number[] = []
  private cells: Cell[] = []
  finish: Finish = 'auto'
  joint = 0

  /** Another writer to these same vertex/index arrays, with its own finish and rigid skin joint. */
  part(joint: number) {
    return Object.assign(new Forge(), this, { joint })
  }

  private face(points: Vector3[], color: number, smooth?: Vector3[], print?: number, seams = 0) {
    const base = this.positions.length / 3
    normal.subVectors(points[1], points[0]).cross(edge.subVectors(points[2], points[0])).normalize()
    const finish = print !== undefined ? 'label' : this.finish === 'auto' ? finishFor(color) : this.finish
    const [rough, metal, kind] = surface[finish]
    const side = Math.abs(normal.x) > Math.max(Math.abs(normal.y), Math.abs(normal.z))
    const top = !side && Math.abs(normal.y) > Math.abs(normal.z)
    const scale = 1 / (finish === 'fabric' ? 116 : finish === 'leather' ? 86 : 166)
    // Each channel holds the distance in hundredths of a millimetre to one physical edge.
    // Ignore triangulation and smooth seams, so the finish only wears on exposed ridges.
    let along = 0, across = 0
    if (seams) {
      along = Math.min(65535, Math.round((points[0].distanceTo(points[1]) + points[2].distanceTo(points[3])) * 50))
      across = Math.min(65535, Math.round((points[0].distanceTo(points[3]) + points[1].distanceTo(points[2])) * 50))
    }
    paint.setHex(color < 0 ? 0xffffff : color)
    for (let i = 0; i < points.length; i++) {
      const point = points[i]
      const n = smooth?.[i] ?? normal
      this.positions.push(point.x, point.y, point.z)
      this.normals.push(n.x, n.y, n.z)
      this.colors.push(paint.r, paint.g, paint.b)
      if (print !== undefined) {
        const col = print % 16, row = Math.floor(print / 16)
        this.texcoords.push((col + (i === 1 || i === 2 ? 0.98 : 0.02)) / 16, 1 - (row + (i < 2 ? 0.98 : 0.02)) / 6)
      } else {
        this.texcoords.push((side ? point.z : point.x) * scale, (top ? -point.z : point.y) * scale)
      }
      this.surfaces.push(rough, metal, color < 0 ? 0 : kind, 255)
      this.edges.push(
        seams & 1 ? i === 0 || i === 3 ? 0 : along : 65535,
        seams & 2 ? i === 1 || i === 2 ? 0 : along : 65535,
        seams & 4 ? i < 2 ? 0 : across : 65535,
        seams & 8 ? i >= 2 ? 0 : across : 65535,
      )
      this.tints.push(Math.max(0, -color))
      this.joints.push(this.joint, 0, 0, 0)
      this.weights.push(1, 0, 0, 0)
    }
    for (let i = 2; i < points.length; i++) this.indices.push(base, base + i - 1, base + i)
  }

  /** Thin laser lettering shares the opaque draw and depth pass with the receiver. */
  label(text: string, at: Point, width: number, height: number, side: keyof typeof glyphAxes,
    color: 'white' | 'black' | 'amber' = 'white') {
    const [right, up] = glyphAxes[side]
    const w = width / text.length
    const hex = color === 'white' ? 0xd4d6cd : color === 'black' ? 0x12181c : 0xff983f
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i) - 32
      if (code <= 0 || code > 94) continue
      const points = square.map(([x, y]) => {
        const p = (i + 0.5 + x * 0.5) * w - width * 0.5
        const q = y * height * 0.5
        return new Vector3(at[0] + p * right[0] + q * up[0], at[1] + p * right[1] + q * up[1],
          at[2] + p * right[2] + q * up[2])
      })
      this.face(points, hex, undefined, code)
    }
  }

  loft(color: number, at: Point, sections: Section[], sides = 10, rotation: Point | Quaternion = [0, 0, 0],
    profile?: number[][]) {
    const q = rotation instanceof Quaternion ? rotation : new Quaternion().setFromEuler(new Euler(...rotation))
    const rim = profile ?? Array.from({ length: sides }, (_, i) => {
      const a = (i + 0.5) * Math.PI * 2 / sides
      return [Math.cos(a), Math.sin(a)]
    })
    const centre = new Vector3(...at)
    const start = this.positions.length
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity)
    const rings = sections.map(([y, w, d, x = 0, z = 0]) => rim.map(([u, v]) => {
      const p = new Vector3(x + u * w / 2, y, z + v * d / 2).applyQuaternion(q).add(centre)
      lo.min(p)
      hi.max(p)
      return p
    }))
    // Analytic ring normals keep fabric, helmets and machined cylinders round.
    // Plate profiles retain their hard silhouette and separate end-cap normals.
    const n = rim.length
    const wrap = this.finish === 'glass' || this.finish === 'fabric' || this.finish === 'leather'
    const smoothed = n >= 6 && (!profile || (rings.length >= 5 && (wrap || n >= 11)))
    const normals = smoothed ? rings.map((ring, r) => ring.map((_, i) => {
      const prev = rings[Math.max(0, r - 1)][i]
      const next = rings[Math.min(rings.length - 1, r + 1)][i]
      unit.subVectors(ring[(i + 1) % n], ring[(i + n - 1) % n])
      return new Vector3().crossVectors(slope.subVectors(next, prev), unit).normalize()
    })) : undefined
    this.face(rings[0], color)
    for (let r = 1; r < rings.length; r++) {
      const last = rings[r - 1], ring = rings[r]
      for (let i = 0; i < n; ++i) {
        const j = (i + 1) % n
        const seams = (r === 1 || ridge(rings[r - 2][i], last[i], ring[i]) ? 1 : 0) |
          (r === rings.length - 1 || ridge(last[i], ring[i], rings[r + 1][i]) ? 2 : 0) |
          (!smoothed && ridge(last[(i + n - 1) % n], last[i], last[j]) ? 4 : 0) |
          (!smoothed && ridge(last[i], last[j], last[(j + 1) % n]) ? 8 : 0)
        this.face([last[i], ring[i], ring[j], last[j]], color,
          normals && [normals[r - 1][i], normals[r][i], normals[r][j], normals[r - 1][j]], undefined, seams)
      }
    }
    this.face(rings[rings.length - 1].reverse(), color)
    this.cells.push({ lo, hi, start, end: this.positions.length, joint: this.joint })
  }

  // Clipped corners around the bore, with an optional second machining pass on both ends.
  plate(color: number, x: number, y: number, z: number, w: number, h: number, d: number,
    bevel = 0, tilt = 0, roll = 0, lip = 0) {
    const u = 1 - Math.min(0.94, 2 * bevel / w)
    const v = 1 - Math.min(0.94, 2 * bevel / h)
    const rim = bevel ? [[-u, -1], [u, -1], [1, -v], [1, v], [u, 1], [-u, 1], [-1, v], [-1, -v]] : square
    const l = Math.min(lip || (bevel >= 3 && d >= 9 ? 0.9 : 0), w * 0.35, h * 0.35, d * 0.4)
    const sections: Section[] = l ? [
      [-d / 2, w - 2 * l, h - 2 * l], [-d / 2 + l, w, h], [d / 2 - l, w, h], [d / 2, w - 2 * l, h - 2 * l],
    ] : [[-d / 2, w, h], [d / 2, w, h]]
    const q = new Quaternion().setFromEuler(new Euler(tilt, 0, roll, 'ZXY'))
    q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2))
    this.loft(color, [x, y, z], sections, 8, q, rim)
  }

  span(color: number, a: Point, b: Point, width: number, endWidth = width, sides = 8, depth = 1) {
    const axis = new Vector3(...b).sub(new Vector3(...a))
    const length = axis.length()
    this.loft(color, a, [[0, width, width * depth], [length, endWidth, endWidth * depth]],
      sides, new Quaternion().setFromUnitVectors(up, axis.normalize()))
  }

  tube(color: number, y: number, z: number, diameter: number, length: number, x = 0, sides = 12) {
    this.span(color, [x, y, z - length / 2], [x, y, z + length / 2], diameter, diameter, sides)
  }

  /** Analytic contact approximation, calculated once per assembled part in its bone's local space. */
  private occlude() {
    const p = this.positions, n = this.normals
    for (const { lo, hi, start, end, joint } of this.cells) {
      const near = this.cells.filter(b => b.joint === joint && b.start !== start &&
        b.hi.x > lo.x - 32 && b.lo.x < hi.x + 32 && b.hi.y > lo.y - 32 && b.lo.y < hi.y + 32 &&
        b.hi.z > lo.z - 32 && b.lo.z < hi.z + 32 &&
        Math.max(b.hi.x - b.lo.x, b.hi.y - b.lo.y, b.hi.z - b.lo.z) > 8)
      if (!near.length) continue
      for (let i = start; i < end; i += 3) {
        const x = p[i] + n[i] * 4, y = p[i + 1] + n[i + 1] * 4, z = p[i + 2] + n[i + 2] * 4
        let mask = 0
        for (const b of near) {
          const l = b.lo, h = b.hi
          const dx = Math.max(l.x - x, 0, x - h.x), dy = Math.max(l.y - y, 0, y - h.y)
          const dz = Math.max(l.z - z, 0, z - h.z)
          const d = dx * dx + dy * dy + dz * dz
          if (d > 900) continue
          const sx = h.x - l.x, sy = h.y - l.y, sz = h.z - l.z
          const area = Math.max(sx * sy, sx * sz, sy * sz)
          const size = Math.min(215, area * 0.115)
          mask = Math.max(mask, size / (d + size + 8))
        }
        this.surfaces[i / 3 * 4 + 3] = Math.round(255 - mask * 102)
      }
    }
  }

  geometry(skinned = false) {
    this.occlude()
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3))
    g.setAttribute('normal', new Float32BufferAttribute(this.normals, 3))
    g.setAttribute('color', new Float32BufferAttribute(this.colors, 3))
    g.setAttribute('uv', new Float32BufferAttribute(this.texcoords, 2))
    g.setAttribute('epSurface', new Uint8BufferAttribute(this.surfaces, 4, true))
    g.setAttribute('epEdges', new Uint16BufferAttribute(this.edges, 4, true))
    g.setIndex(this.indices)
    if (skinned) {
      g.setAttribute('skinIndex', new Uint16BufferAttribute(this.joints, 4))
      g.setAttribute('skinWeight', new Float32BufferAttribute(this.weights, 4))
    }
    return g
  }

  // Positions, normals and skinning are shared between both squads.
  uniform() {
    const base = this.geometry(true)
    const other = new BufferGeometry().setIndex(base.index)
    for (const [key, value] of Object.entries(base.attributes)) {
      other.setAttribute(key, key === 'color' ? value.clone() : value)
    }
    const tints = this.tints
    const dye = (g: BufferGeometry, hex: string) => {
      const c = new Color(hex)
      const attribute = g.getAttribute('color')
      for (let i = 0; i < tints.length; i++) {
        const f = tints[i]
        if (f) attribute.setXYZ(i, f * c.r, f * c.g, f * c.b)
      }
      attribute.needsUpdate = true
    }
    dye(base, '#20edce')
    return { ally: base, enemy: other, setEnemy: (hex: string) => dye(other, hex) }
  }
}

export const ink = 0x101621, rubber = 0x202733, graphite = 0x36404e, steel = 0x68798a
export const silver = 0xb8c7cd, ivory = 0xf5eee0, orange = 0xff5828, ice = 0x81f6f5
export const sides = [-1, 1] as const
