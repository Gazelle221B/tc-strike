import {
  DataTexture, LinearFilter, Mesh, MeshBasicMaterial, RepeatWrapping, SphereGeometry, SRGBColorSpace, Vector3,
} from 'three/webgpu'
import type { PerspectiveCamera, Scene } from 'three/webgpu'

/** One opaque sky draw in either mode. Only the optional bake ever samples a volume. */
export class CloudLayer {
  private readonly fallback
  private readonly sun: Vector3
  private worker?: Worker
  private dome?: Mesh<SphereGeometry, MeshBasicMaterial>
  private requested = false
  private lastTime?: number
  private elapsed = 0

  constructor(private readonly scene: Scene) {
    this.fallback = scene.getObjectByName('port-sky')
    const light = scene.getObjectByProperty('isDirectionalLight', true)
    this.sun = (light?.position.clone() ?? new Vector3(-25, 35, 22)).normalize()
  }

  private start(renderOrder: number) {
    this.requested = true
    try {
      const worker = new Worker(new URL('./cloudBake.worker.ts', import.meta.url), { type: 'module' })
      this.worker = worker
      worker.onerror = () => this.stop()
      worker.postMessage([this.sun.x / this.sun.y, this.sun.z / this.sun.y])
      worker.onmessage = ({ data }: MessageEvent<{ pixels: Uint8Array<ArrayBuffer>, width: number, height: number }>) => {
        this.stop()
        const map = new DataTexture(data.pixels, data.width, data.height)
        map.colorSpace = SRGBColorSpace
        map.wrapS = RepeatWrapping
        map.minFilter = map.magFilter = LinearFilter
        map.needsUpdate = true
        // Mirror X to make an inward dome. Its rays run from -15° to the zenith.
        const geometry = new SphereGeometry(150, 80, 26, Math.PI / 2, Math.PI * 2, 0, Math.PI * 7 / 12)
        geometry.scale(-1, 1, 1)
        const dome = new Mesh(geometry, new MeshBasicMaterial({ map, fog: false, depthWrite: false }))
        dome.name = 'port-clouds'
        dome.renderOrder = renderOrder
        dome.visible = false
        this.scene.add(dome)
        this.dome = dome
      }
    } catch {
      // Worker construction may be blocked by the host. Keep the original painted sky.
      this.stop()
    }
  }

  private stop() {
    if (!this.worker) return
    this.worker.onmessage = this.worker.onerror = null
    this.worker.terminate()
    this.worker = undefined
  }

  update(nowMs: number, camera: PerspectiveCamera, enabled: boolean, reduced: boolean): void {
    if (!this.fallback) return
    if (enabled && !this.requested) this.start(this.fallback.renderOrder)
    if (!this.dome) return
    this.dome.visible = enabled
    this.fallback.visible = !enabled
    if (enabled && !reduced && this.lastTime !== undefined) {
      this.elapsed += Math.min(100, Math.max(0, nowMs - this.lastTime))
    }
    this.lastTime = enabled && !reduced ? nowMs : undefined
    // A small rotation about the light direction keeps the sun fixed as the banks drift.
    this.dome.position.copy(camera.position)
    this.dome.quaternion.setFromAxisAngle(this.sun, 0.055 * Math.sin(this.elapsed / 45000))
  }

  get baking() { return !!this.worker }
  get active() { return !!this.dome?.visible }

  resetTime() {
    this.elapsed = 0
    this.lastTime = undefined
  }

  dispose(): void {
    this.stop()
    if (this.fallback) this.fallback.visible = true
    if (!this.dome) return
    this.dome.removeFromParent()
    this.dome.geometry.dispose()
    this.dome.material.map?.dispose()
    this.dome.material.dispose()
    this.dome = undefined
  }
}
