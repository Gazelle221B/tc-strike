import { DirectionalLight, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3 } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CloudLayer } from '../render/clouds'

function setup() {
  const scene = new Scene()
  const camera = new PerspectiveCamera()
  const original = new Mesh()
  original.name = 'port-sky'
  original.renderOrder = 3
  const sun = new DirectionalLight()
  sun.position.set(-25, 35, 22)
  scene.add(original, sun)
  const layer = new CloudLayer(scene)
  const worker = {
    postMessage: vi.fn(), terminate: vi.fn(),
    onmessage: null as ((event: { data: object }) => void) | null,
    onerror: null as (() => void) | null,
  }
  vi.stubGlobal('Worker', class { constructor() { return worker } })
  const update = (now: number, enabled = true, reduced = false) => layer.update(now, camera, enabled, reduced)
  const finish = () => worker.onmessage?.({ data: { pixels: new Uint8Array(4), width: 1, height: 1 } })
  return { scene, original, camera, sun, layer, worker, update, finish }
}

afterEach(() => vi.unstubAllGlobals())

describe('CloudLayer', () => {
  it('bakes lazily, swaps one opaque sky, and frees its own resources', () => {
    const { scene, original, layer, worker, update, finish } = setup()
    update(0, false)
    expect(worker.postMessage).not.toHaveBeenCalled()
    update(10)
    update(20, false)
    finish()
    const sky = scene.getObjectByName('port-clouds') as Mesh<SphereGeometry, MeshBasicMaterial>
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(sky.visible).toBe(false)
    expect(original.visible).toBe(true)
    update(30)
    expect(worker.postMessage).toHaveBeenCalledOnce()
    expect(original.visible).toBe(false)
    expect(sky.visible).toBe(true)
    expect(sky.renderOrder).toBe(original.renderOrder)
    expect(sky.material).toMatchObject({ depthWrite: false, transparent: false, fog: false })
    const disposed = [sky.geometry, sky.material, sky.material.map!].map(item => vi.spyOn(item, 'dispose'))
    layer.dispose()
    expect(original.visible).toBe(true)
    expect(scene.getObjectByName('port-clouds')).toBeUndefined()
    for (const dispose of disposed) expect(dispose).toHaveBeenCalledOnce()
  })

  it('keeps the sun fixed and freezes drift without freezing camera tracking', () => {
    const { scene, camera, sun, update, finish, layer } = setup()
    update(0)
    finish()
    update(100)
    update(200)
    const sky = scene.getObjectByName('port-clouds')!
    const orientation = sky.quaternion.clone()
    expect(orientation.x).not.toBe(0)
    expect(new Vector3().copy(sun.position).applyQuaternion(orientation).distanceTo(sun.position)).toBeLessThan(1e-9)
    camera.position.set(25, 1.65, -20)
    update(41000, true, true)
    update(51000, true, true)
    expect(sky.quaternion.equals(orientation)).toBe(true)
    expect(sky.position.equals(camera.position)).toBe(true)
    layer.dispose()
  })

  it('retains the painted sky if the worker fails or the scene closes during baking', () => {
    for (const fail of [false, true]) {
      const { scene, original, worker, update, layer, finish } = setup()
      update(0)
      if (fail) worker.onerror?.()
      else layer.dispose()
      finish()
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect(original.visible).toBe(true)
      expect(scene.getObjectByName('port-clouds')).toBeUndefined()
    }
  })
})
