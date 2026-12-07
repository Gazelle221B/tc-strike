import {
  HemisphereLight, Mesh, PerspectiveCamera, Scene, Sprite, Vector3, WebGPURenderer,
} from 'three/webgpu'
import type { BufferGeometry, Material, Texture } from 'three/webgpu'
import { decodeAngles } from '../game/input'
import { layout } from '../game/layout'
import type { GameEvent, GameView } from '../game/layout'
import type { Settings } from '../game/settings'
import { params } from '../game/sim'
import { Actors, ViewModel } from './actors'
import { Effects } from './fx'
import { addMap } from './world'

export type Backend = 'webgpu' | 'webgl2'
const gpuMessages = {
  'E-GPU-01': 'この環境は WebGPU に対応していません。',
  'E-GPU-02': '利用できる GPU アダプターが見つかりません。',
  'E-GPU-03': 'GPU レンダラーを初期化できません。',
}

export class GpuError extends Error {
  constructor(readonly code: keyof typeof gpuMessages, cause?: unknown) {
    super(gpuMessages[code], { cause })
  }
}

export function effectiveFov(view: GameView, settings: Settings) {
  const cameraSlot = view.view.spectateSlot === layout.none ? view.header.localSlot : view.view.spectateSlot
  const player = view.players.find((p) => p.slot === cameraSlot)
  if (player && player.flags & layout.playerFlags.scoped) {
    return params.weapons[player.weaponId]?.scope?.fovDeg ?? settings.fov
  }
  return settings.fov
}

export class GameRenderer {
  static async create(canvas: HTMLCanvasElement, settings: Settings, forceWebGL: boolean,
    onDeviceLost: (message: string) => void) {
    const powerPreference = 'high-performance'
    let adapter: GPUAdapter | undefined
    if (!forceWebGL) {
      if (!navigator.gpu) throw new GpuError('E-GPU-01')
      try {
        adapter = await navigator.gpu.requestAdapter({ powerPreference }) ?? undefined
      } catch (error) {
        throw new GpuError('E-GPU-02', error)
      }
      if (!adapter) throw new GpuError('E-GPU-02')
    }
    let renderer: WebGPURenderer | undefined
    let device: GPUDevice | undefined
    try {
      device = await adapter?.requestDevice()
      renderer = new WebGPURenderer({ canvas, antialias: true, alpha: false, powerPreference, forceWebGL, device })
      let loss: string | undefined
      renderer.onDeviceLost = (info) => {
        loss = info.message || info.reason || info.api
        onDeviceLost(loss)
      }
      await renderer.init()
      const hasWebGPU = 'isWebGPUBackend' in renderer.backend && renderer.backend.isWebGPUBackend === true
      if (hasWebGPU === forceWebGL || loss) throw new Error(loss ?? 'Unexpected graphics backend')
      return new GameRenderer(renderer, canvas, settings, hasWebGPU ? 'webgpu' : 'webgl2', device)
    } catch (error) {
      if (renderer?.hasInitialized()) {
        renderer.onDeviceLost = () => {}
        renderer.dispose()
      }
      device?.destroy()
      throw new GpuError('E-GPU-03', error)
    }
  }

  private readonly scene = new Scene()
  private readonly viewScene = new Scene()
  private readonly camera = new PerspectiveCamera(74, 1, 0.04, 160)
  private readonly viewCamera = new PerspectiveCamera(54, 1, 0.025, 10)
  private readonly actors: Actors
  private readonly effects: Effects
  private readonly model: ViewModel
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  private shotAt = -Infinity
  private width = 0
  private height = 0
  private scale = 0

  private constructor(private readonly renderer: WebGPURenderer, private readonly canvas: HTMLCanvasElement,
    private readonly settings: Settings, readonly backend: Backend, private readonly device?: GPUDevice) {
    renderer.shadowMap.enabled = settings.shadows
    addMap(this.scene, settings.shadows)
    this.actors = new Actors(this.scene, settings)
    this.viewScene.add(new HemisphereLight('#dfe8f0', '#4a5560', 2.5))
    this.model = new ViewModel(this.viewScene)
    this.effects = new Effects(this.scene, this.viewScene, settings.enemyColor === 'yellow' ? '#ffd400' : '#e14b52', this.reduced)
  }

  private resize(fov: number) {
    const width = Math.max(1, this.canvas.clientWidth)
    const height = Math.max(1, this.canvas.clientHeight)
    const scale = window.devicePixelRatio * this.settings.renderScale
    const resized = width !== this.width || height !== this.height || scale !== this.scale
    if (resized) {
      this.width = width
      this.height = height
      this.scale = scale
      this.renderer.setPixelRatio(scale)
      this.renderer.setSize(width, height, false)
      this.camera.aspect = this.viewCamera.aspect = width / height
      this.viewCamera.updateProjectionMatrix()
    }
    if (resized || fov !== this.camera.fov) {
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }
  }

  draw(view: GameView, aim: { yaw: number; pitch: number }, events: GameEvent[], now: number) {
    const ownSlot = view.header.localSlot
    const spectate = view.view.spectateSlot !== layout.none
    const cameraSlot = spectate ? view.view.spectateSlot : ownSlot
    const player = view.players.find((p) => p.slot === cameraSlot)
    const scoped = !!(player && player.flags & layout.playerFlags.scoped)
    const weapon = player?.weaponId ?? -1
    const look = spectate && player ? decodeAngles(player.yaw, player.pitch) : aim
    const position = player?.position ?? view.local.position
    this.camera.position.set(position[0], position[1] + view.view.eyeHeight, position[2])
    const kick = this.reduced ? 0 : params.view.kickScale
    this.camera.rotation.set(look.pitch + view.view.recoilPitch * kick,
      look.yaw + view.view.recoilYaw * kick, 0, 'YXZ')
    this.actors.update(view, cameraSlot)
    this.resize(effectiveFov(view, this.settings))
    const kinds = layout.eventKind
    events.forEach((event, index) => {
      if (event.kind === kinds.shot && event.arg !== 0) {
        const shooter = view.players.find((p) => p.slot === event.slotA)
        if (!shooter) return
        const own = event.slotA === cameraSlot
        const next = events[index + 1]
        const enemyHit = next?.slotA === event.slotA && next?.tickLo === event.tickLo &&
          (next.kind === kinds.hitBody || next.kind === kinds.hitHead)
        const from = own
          ? new Vector3(0.22, -0.17, -0.67).applyQuaternion(this.camera.quaternion).add(this.camera.position)
          : new Vector3(shooter.position[0], shooter.position[1] + 1.33, shooter.position[2])
        this.effects.shot(from, event.position, now, own, !enemyHit)
        if (own) this.shotAt = now
      }
      if (event.kind === kinds.hitBody || event.kind === kinds.hitHead) this.effects.hit(event.position, now)
    })
    this.model.update(weapon, scoped, view, now, this.shotAt, this.reduced)
    this.effects.update(now, this.model.muzzle(weapon), !scoped)
    this.renderer.autoClear = true
    this.renderer.render(this.scene, this.camera)
    this.renderer.clearDepth()
    this.renderer.autoClear = false
    this.renderer.render(this.viewScene, this.viewCamera)
  }

  dispose() {
    this.renderer.onDeviceLost = () => {}
    const geometries = new Set<BufferGeometry>()
    const materials = new Set<Material>()
    const textures = new Set<Texture>()
    for (const scene of [this.scene, this.viewScene]) {
      scene.traverse((object) => {
        if (object instanceof Mesh || object instanceof Sprite) {
          if (object instanceof Mesh) geometries.add(object.geometry)
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
            materials.add(material)
            if ('map' in material && material.map) textures.add(material.map)
          }
        }
      })
    }
    for (const texture of textures) texture.dispose()
    for (const material of materials) material.dispose()
    for (const geometry of geometries) geometry.dispose()
    this.renderer.dispose()
    this.device?.destroy()
  }
}
