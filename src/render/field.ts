import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, Mesh, OctahedronGeometry, PlaneGeometry, RingGeometry,
  SphereGeometry, TorusGeometry, Vector3, Vector4,
} from 'three/webgpu'
import type { Material, PerspectiveCamera, Scene } from 'three/webgpu'
import { createFieldMaterials, timePeriod } from './fieldShaders'
import type { FieldData } from './fieldShaders'

export interface FieldVisual {
  kind: 'veil' | 'scan' | 'anchor' | 'charge' | 'echo'
  position: [number, number, number]
  radius: number
  progress: number
  color: string
}

type Part = 'veil' | 'inside' | 'scan' | 'emitter' | 'ripple' | 'charge' | 'echo'
type FieldMesh = Mesh<BufferGeometry, Material> & { userData: FieldData }

/** Nearest fields of each kind that may raymarch in one frame. The rest use plain meshes. */
export const marchBudget: Record<FieldVisual['kind'], number> = { veil: 6, scan: 3, anchor: 4, charge: 2, echo: 12 }
/** A 144 x 72 sphere's facets sink by at most cos(pi/144)^2, so this keeps every facet outside the gameplay radius. */
export const hullScale = 1.0005

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

function merge(...parts: BufferGeometry[]) {
  const flat = parts.map((part) => part.index ? part.toNonIndexed() : part)
  const positions = new Float32Array(flat.reduce((sum, part) => sum + part.attributes.position.array.length, 0))
  let offset = 0
  for (const part of flat) {
    positions.set(part.attributes.position.array, offset)
    offset += part.attributes.position.array.length
  }
  return new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3))
}

const floorRing = (inner: number, outer: number, segments = 64) =>
  new RingGeometry(inner, outer, segments).rotateX(-Math.PI / 2)

const floorTicks = (count: number, inner: number, width: number) => Array.from({ length: count }, (_, i) =>
  new PlaneGeometry(1 - inner, width).translate((1 + inner) / 2, 0, 0).rotateX(-Math.PI / 2)
    .rotateY(i / count * Math.PI * 2))

class Pool {
  private readonly meshes: FieldMesh[] = []
  private used = 0

  constructor(private readonly scene: Scene, private readonly geometry: BufferGeometry,
    private readonly material: Material, private readonly renderOrder: number) {
    // One degenerate instance on the first frame builds the pipeline during loading, not in a fight.
    const mesh = this.next()
    mesh.frustumCulled = false
    mesh.scale.setScalar(0)
  }

  next() {
    let mesh = this.meshes[this.used++]
    if (!mesh) {
      mesh = new Mesh(this.geometry, this.material) as FieldMesh
      mesh.userData = { origin: new Vector3(), shape: new Vector4(1, 0, 1, 1), tint: new Color() }
      mesh.renderOrder = this.renderOrder
      this.meshes.push(mesh)
      this.scene.add(mesh)
    }
    mesh.visible = mesh.frustumCulled = true
    return mesh
  }

  begin() { this.used = 0 }

  end() {
    for (let i = this.used; i < this.meshes.length; i++) this.meshes[i].visible = false
  }
}

export class FieldRenderer {
  private readonly time: { value: number }
  private readonly march: Record<Part, Pool>
  private readonly plain: Record<Part, Pool>
  private readonly pools: Pool[]
  private readonly order: FieldVisual[] = []
  private readonly eye = new Vector3()
  private warm = false

  constructor(scene: Scene) {
    const { time, march, plain } = createFieldMaterials()
    this.time = time
    const hull = new SphereGeometry(hullScale, 144, 72)
    const shell = new SphereGeometry(1, 16, 12)
    const box = new BoxGeometry()
    // Opaque veils draw after the map, so early depth testing skips the parts behind walls.
    const pool = (geometry: BufferGeometry, material: Material, order = 5) => new Pool(scene, geometry, material, order)
    this.march = {
      veil: pool(hull, march.veil, 1),
      inside: pool(shell, march.inside, 1),
      scan: pool(box, march.scan),
      emitter: pool(box, march.emitter),
      ripple: pool(box, march.ripple),
      charge: pool(box, march.charge),
      echo: pool(box, march.echo),
    }
    const hoop = (radius: number) => new TorusGeometry(radius, 0.014, 5, 40)
    this.plain = {
      veil: pool(hull, plain.veil, 1),
      inside: pool(shell, plain.inside, 1),
      scan: pool(merge(floorRing(0.988, 1, 96), floorRing(0.936, 0.941, 96), ...floorTicks(36, 0.94, 0.004)), plain.flat),
      emitter: pool(merge(new OctahedronGeometry(0.155).translate(0, 0.2, 0), floorRing(0.215, 0.23, 32)), plain.flat),
      ripple: pool(merge(floorRing(0.99, 1), floorRing(0.663, 0.668), floorRing(0.33, 0.335)), plain.flat),
      charge: pool(merge(hoop(0.66).translate(0, 1.05, 0), hoop(0.54).rotateX(Math.PI / 2).translate(0, 1.05, 0),
        hoop(0.42).rotateY(Math.PI / 2).translate(0, 1.05, 0), floorRing(0.9, 0.93)), plain.flat),
      echo: pool(merge(floorRing(0.95, 1, 48), floorRing(0.74, 0.76, 48), floorRing(0.51, 0.52, 48)), plain.flat),
    }
    this.pools = [...Object.values(this.march), ...Object.values(this.plain)]
  }

  /** Call once per frame after the camera pose and projection are final and before rendering the scene. */
  update(nowMs: number, camera: PerspectiveCamera, fields: readonly FieldVisual[], enabled: boolean, reduced: boolean): void {
    if (this.warm) for (const pool of this.pools) pool.begin()
    this.warm = true
    this.time.value = nowMs / 1000 % timePeriod
    camera.getWorldPosition(this.eye)
    this.order.length = 0
    for (const field of fields) if (field.radius > 0) this.order.push(field)
    if (this.order.length > 1) this.order.sort((a, b) => this.distance(a) - this.distance(b))
    const budget = { ...marchBudget }
    const raymarch = enabled && !reduced
    for (const field of this.order) this.place(field, camera, raymarch && budget[field.kind]-- > 0, reduced)
    for (const pool of this.pools) pool.end()
  }

  private distance({ position: [x, y, z] }: FieldVisual) {
    return Math.hypot(x - this.eye.x, y - this.eye.y, z - this.eye.z)
  }

  private place(field: FieldVisual, camera: PerspectiveCamera, raymarch: boolean, reduced: boolean) {
    const { kind, radius } = field
    const progress = clamp(field.progress, 0, 1)
    const distance = this.distance(field)
    // Projected size drives the step count; the shader loop exits early on this uniform without a recompile.
    const detail = clamp(radius * 5 / Math.max(distance, 0.01), 0, 1)
    if (kind === 'veil') {
      const seed = Math.abs(field.position[0] * 1.7 + field.position[2] * 2.3) % 7
      const slope = Math.tan(camera.getEffectiveFOV() * Math.PI / 360)
      const corner = camera.near * Math.hypot(1, slope, slope * camera.aspect)
      if (distance < radius * hullScale + corner * 1.05) {
        // The near plane would clip the hull here, so a shell just beyond it carries the smoke instead.
        const mesh = this.fill('inside', field, raymarch, progress, 3, seed)
        mesh.position.copy(this.eye)
        mesh.scale.setScalar(corner * 1.08)
      } else {
        this.fill('veil', field, raymarch, progress, 6 + Math.round(10 * detail), seed).scale.setScalar(radius)
      }
      return
    }
    if (kind === 'anchor') {
      const emitter = this.fill('emitter', field, raymarch, progress, 10 + Math.round(14 * clamp(4 / distance, 0, 1)), 0.9)
      if (raymarch) this.bound(emitter, 0.26, 0.44)
      const ripple = this.fill('ripple', field, raymarch, progress, 12 + Math.round(12 * detail), raymarch ? 0.6 : 0.45)
      if (raymarch) this.bound(ripple, radius + 0.06, 0.1)
      else this.lay(ripple, radius)
      return
    }
    if (kind === 'charge') {
      const mesh = this.fill('charge', field, raymarch, progress, 14 + Math.round(18 * detail), raymarch ? 0.9 : 0.75)
      if (raymarch) this.bound(mesh, radius * 1.02, radius * 2.36)
      else this.lay(mesh, radius)
      return
    }
    const fade = reduced ? 0.7 : Math.min(1, (1 - progress) * (kind === 'scan' ? 4 : 1.6))
    const wave = reduced ? radius : Math.max(0.03, radius * progress)
    const mesh = this.fill(kind, field, raymarch, progress, kind === 'scan' ? 16 + Math.round(12 * detail)
      : 10 + Math.round(10 * detail), fade * (kind === 'scan' ? 0.75 : 0.9))
    if (!raymarch) this.lay(mesh, wave)
    else if (kind === 'scan') this.bound(mesh, wave + 0.06, wave + 0.06)
    else this.bound(mesh, wave + radius * 0.02 + 0.05, radius * 0.03 + 0.08)
  }

  private fill(part: Part, field: FieldVisual, raymarch: boolean, progress: number, steps: number, last: number) {
    const mesh = (raymarch ? this.march : this.plain)[part].next()
    mesh.userData.origin.set(...field.position)
    mesh.userData.shape.set(field.radius, progress, steps, last)
    mesh.userData.tint.set(field.color)
    mesh.position.set(...field.position)
    mesh.scale.setScalar(1)
    return mesh
  }

  /** Fits the raymarched box to `half` metres around the position and from the floor up to `height`. */
  private bound(mesh: FieldMesh, half: number, height: number) {
    mesh.position.y += height / 2
    mesh.scale.set(half * 2, height, half * 2)
  }

  private lay(mesh: FieldMesh, radius: number) {
    mesh.position.y += 0.02
    mesh.scale.setScalar(radius)
  }
}
