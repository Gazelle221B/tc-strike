import { Mesh, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import type { Material } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { FieldRenderer, hullScale, marchBudget } from '../render/field'
import type { FieldVisual } from '../render/field'

const field = (kind: FieldVisual['kind'], extra: Partial<FieldVisual> = {}): FieldVisual =>
  ({ kind, position: [0, 0, -5], radius: 2, progress: 0.5, color: '#3fd6c6', ...extra })

function setup(...eye: number[]) {
  const scene = new Scene()
  const renderer = new FieldRenderer(scene)
  const camera = new PerspectiveCamera(74, 16 / 9, 0.04, 160)
  camera.position.set(eye[0] ?? 0, eye[1] ?? 1.6, eye[2] ?? 2)
  const update = (fields: FieldVisual[], enabled = true, reduced = false, now = 0) =>
    renderer.update(now, camera, fields, enabled, reduced)
  const shown = () => scene.children.filter((child): child is Mesh => child instanceof Mesh && child.visible)
  update([])
  return { scene, camera, update, shown }
}
const depthNode = (mesh: Mesh) => (mesh.material as Material & { depthNode: unknown }).depthNode

describe('FieldRenderer', () => {
  it('warms every pipeline once, then draws nothing without fields', () => {
    const { update, shown } = setup()
    expect(shown().length).toBeGreaterThan(0)
    expect(shown().every((mesh) => mesh.scale.x === 0 && !mesh.frustumCulled)).toBe(true)
    update([])
    expect(shown()).toHaveLength(0)
  })

  it.each([[true, false], [false, false], [true, true]])('keeps the veil hull opaque and on its radius (enabled %s, reduced %s)', (enabled, reduced) => {
    const { update, shown } = setup()
    for (const progress of [0, 0.5, 1]) {
      update([field('veil', { progress })], enabled, reduced)
      const [veil, ...rest] = shown()
      expect(rest).toHaveLength(0)
      expect(veil.material).toMatchObject({ transparent: false, depthTest: true, depthWrite: true })
      expect(veil.position.toArray()).toEqual([0, 0, -5])
      const { position } = veil.geometry.attributes
      const index = veil.geometry.index!
      const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
      let nearest = Infinity
      for (let i = 0; i < index.count; i += 3) {
        a.fromBufferAttribute(position, index.getX(i))
        b.fromBufferAttribute(position, index.getX(i + 1)).sub(a)
        c.fromBufferAttribute(position, index.getX(i + 2)).sub(a)
        nearest = Math.min(nearest, Math.abs(b.cross(c).normalize().dot(a)))
      }
      expect(nearest * veil.scale.x).toBeGreaterThanOrEqual(2)
      expect(hullScale * veil.scale.x).toBeLessThan(2.01)
    }
  })

  it.each([true, false])('switches to a camera shell beyond the near plane inside a veil (enabled %s)', (enabled) => {
    const veil = field('veil', { position: [0, 0, 0], radius: 3 })
    for (const [distance, inside] of [[0, true], [2.9, true], [3.03, true], [3.2, false], [9, false]] as const) {
      const { update, shown, camera } = setup(distance, 0, 0)
      update([veil], enabled)
      const [mesh] = shown()
      expect(mesh.position.equals(camera.position), String(distance)).toBe(inside)
      if (!inside) continue
      const corner = new Vector3(1, 1, -1).applyMatrix4(camera.projectionMatrixInverse).length()
      const { position } = mesh.geometry.attributes
      let facet = Infinity
      const index = mesh.geometry.index!
      for (let i = 0; i < index.count; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(position, index.getX(i + k)))
        facet = Math.min(facet, Math.abs(b.sub(a).cross(c.sub(a)).normalize().dot(a)))
      }
      expect(facet * mesh.scale.x).toBeGreaterThan(corner)
      expect(mesh.scale.x).toBeLessThan(0.1)
    }
  })

  it('depth-tests every hologram and raymarches only when enabled without reduced motion', () => {
    for (const kind of ['scan', 'anchor', 'charge', 'echo'] as const) {
      const { update, shown } = setup()
      for (const [enabled, reduced] of [[true, false], [false, false], [true, true]]) {
        update([field(kind)], enabled, reduced)
        expect(shown()).toHaveLength(kind === 'anchor' ? 2 : 1)
        for (const mesh of shown()) {
          expect(mesh.material).toMatchObject({ transparent: true, depthTest: true, depthWrite: false })
          expect(depthNode(mesh) !== null).toBe(enabled && !reduced)
        }
      }
    }
  })

  it('bounds the scan by its current wave and freezes the size for reduced motion', () => {
    const { update, shown } = setup()
    const width = (progress: number, reduced: boolean) => {
      update([field('scan', { progress, radius: 10 })], true, reduced)
      return shown()[0].scale.x
    }
    expect(width(0.2, false)).toBeCloseTo(4.12)
    expect(width(0.8, false)).toBeCloseTo(16.12)
    expect(width(0.2, true)).toBe(width(0.8, true))
  })

  it('gives the raymarch budget to the nearest fields', () => {
    const { update, shown } = setup()
    const echoes = Array.from({ length: 40 }, (_, i) => field('echo', { position: [0, 0, -40 + i] }))
    update(echoes)
    const marched = shown().filter((mesh) => depthNode(mesh) !== null)
    expect(shown()).toHaveLength(40)
    expect(marched).toHaveLength(marchBudget.echo)
    const eyeDistance = (mesh: Mesh) => Math.hypot(mesh.userData.origin.z - 2, 1.6)
    const plain = shown().filter((mesh) => depthNode(mesh) === null)
    expect(Math.max(...marched.map(eyeDistance))).toBeLessThan(Math.min(...plain.map(eyeDistance)))
  })

  it('reuses meshes and never invalidates materials while animating', () => {
    const { scene, update } = setup()
    const frame = (i: number) => update((['veil', 'scan', 'anchor', 'charge', 'echo'] as const).map((kind, k) =>
      field(kind, { progress: i / 50, position: [k * 3 - 6, 0, -5 - i / 10], color: i % 2 ? '#f00' : '#0ff' })), true, false, i * 16)
    frame(0)
    const meshes = [...scene.children]
    const versions = () => meshes.map((mesh) => ((mesh as Mesh).material as Material).version)
    const before = versions()
    for (let i = 1; i <= 50; i++) frame(i)
    expect(scene.children).toEqual(meshes)
    expect(versions()).toEqual(before)
  })

  it('skips empty fields and leaves the caller’s list untouched', () => {
    const { update, shown } = setup()
    const fields = Object.freeze([field('echo', { position: [0, 0, -30] }), field('scan', { radius: 0 }), field('charge')])
    update(fields as unknown as FieldVisual[])
    expect(shown()).toHaveLength(2)
  })
})
