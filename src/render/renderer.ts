import {
  HemisphereLight, Mesh, PerspectiveCamera, Scene, Sprite, Vector3, WebGPURenderer,
} from 'three/webgpu'
import type { BufferGeometry, Material, Texture } from 'three/webgpu'
import { decodeAngles } from '../game/input'
import { layout } from '../game/layout'
import type { Aim, Echo } from '../game/session'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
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
  private damageAt = -Infinity
  private blastAt = -Infinity
  private beepAt = -Infinity
  private predictedAt = -Infinity
  private predictedCounter?: number
  private width = 0
  private height = 0
  private scale = 0

  private constructor(private readonly renderer: WebGPURenderer, private readonly canvas: HTMLCanvasElement,
    private readonly settings: Settings, readonly backend: Backend, private readonly device?: GPUDevice) {
    renderer.shadowMap.enabled = settings.shadows
    addMap(this.scene, true)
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

  draw(view: GameView, aim: Aim, events: GameEvent[], echoes: Echo[], now: number,
    los: (from: Vec3, to: Vec3) => boolean) {
    const ownSlot = view.header.localSlot
    const spectate = view.view.spectateSlot !== layout.none
    const cameraSlot = spectate ? view.view.spectateSlot : ownSlot
    const player = view.players.find((p) => p.slot === cameraSlot)
    const scoped = !!(player && player.flags & layout.playerFlags.scoped)
    const weapon = player && player.hp > 0 ? player.weaponId : -1
    const look = spectate && player ? decodeAngles(player.yaw, player.pitch) : aim
    const position = player?.position ?? view.local.position
    this.camera.position.set(position[0], position[1] + view.view.eyeHeight, position[2])
    const kinds = layout.eventKind
    for (const event of events) {
      if ((event.kind === kinds.hitBody || event.kind === kinds.hitHead) && event.slotB === ownSlot) this.damageAt = now
      if (event.kind === kinds.bombBeep || event.kind === kinds.planted) this.beepAt = now
      if (event.kind === kinds.exploded) {
        this.blastAt = now
        this.effects.explode(event.position, now)
      }
    }
    const kick = this.reduced ? 0 : params.view.kickScale
    const hurt = this.reduced ? 0 : Math.PI / 360 * Math.max(0, 1 - (now - this.damageAt) / 100)
    const shake = this.reduced ? 0 : 0.006 * Math.max(0, 1 - (now - this.blastAt) / 300)
    this.camera.rotation.set(look.pitch + view.view.recoilPitch * kick + hurt + shake * Math.sin(now / 13),
      look.yaw + view.view.recoilYaw * kick + shake * Math.cos(now / 19), 0, 'YXZ')
    this.actors.update(view, cameraSlot, this.settings, now - this.beepAt < 140)
    this.renderer.shadowMap.enabled = this.settings.shadows
    this.resize(effectiveFov(view, this.settings))
    const muzzle = () => new Vector3(0.22, -0.17, -0.67).applyQuaternion(this.camera.quaternion).add(this.camera.position)
    let confirmed = false
    events.forEach((event, index) => {
      if (event.kind === kinds.shot && event.arg !== 0) {
        const shooter = view.players.find((p) => p.slot === event.slotA)
        if (!shooter) return
        const own = event.slotA === cameraSlot
        const next = events[index + 1]
        const enemyHit = next?.slotA === event.slotA && next?.tickLo === event.tickLo &&
          (next.kind === kinds.hitBody || next.kind === kinds.hitHead)
        const from = own
          ? muzzle()
          : new Vector3(...(event.source ?? shooter.position)).add(new Vector3(0, 1.33, 0))
        const predicted = own && !spectate && now - this.predictedAt < 100
        this.effects.shot(from, event.position, now, own, !enemyHit, !predicted)
        if (own) {
          confirmed = true
          if (!predicted) this.shotAt = now
          this.predictedAt = -Infinity
        }
      }
      if (event.kind === kinds.hitBody || event.kind === kinds.hitHead) this.effects.hit(event.position, now)
    })
    const local = view.local
    const active = view.header.phase === layout.phase.live || view.header.phase === layout.phase.bombPlanted
    const ammo = weapon === 1 ? local.magPistol : local.magPrimary
    if (!confirmed && active && aim.fire && !spectate && player && player.hp > 0 && weapon > 0 &&
        ammo > 0 && local.fireCd <= 1 && !local.reloadLeft && !local.switchLeft &&
        !(view.view.interact && local.prevButtons & layout.buttons.use) &&
        (!(local.prevButtons & layout.buttons.fire) || params.weapons[weapon]?.automatic) &&
        this.predictedCounter !== local.shotCounter) {
      this.predictedCounter = local.shotCounter
      this.predictedAt = this.shotAt = now
      const eye = this.camera.position.toArray()
      const direction = new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion)
      const at = (distance: number): Vec3 => [
        eye[0] + direction.x * distance, eye[1] + direction.y * distance, eye[2] + direction.z * distance,
      ]
      let far = 100
      let near = 0
      if (!los(eye, at(far))) {
        for (let i = 0; i < 10; i++) {
          const midpoint = (near + far) * 0.5
          if (los(eye, at(midpoint))) near = midpoint
          else far = midpoint
        }
      }
      this.effects.shot(muzzle(), at(far), now, true, false)
    }
    if (!aim.fire) this.predictedCounter = undefined
    const enemy = this.settings.enemyColor === 'yellow' ? '#ffd400' : '#e14b52'
    this.model.update(weapon, scoped, view, aim, now, this.shotAt, this.reduced)
    this.effects.update(now, this.model.muzzle(weapon), !scoped, echoes, enemy)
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
