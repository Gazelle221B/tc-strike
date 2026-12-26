import {
  HemisphereLight, Mesh, PerspectiveCamera, Scene, Sprite, Vector3, WebGPURenderer,
} from 'three/webgpu'
import type { BufferGeometry, Material, Texture } from 'three/webgpu'
import { decodeAngles } from '../game/input'
import { layout } from '../game/layout'
import type { Aim, Echo } from '../game/session'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { enemyHex } from '../game/settings'
import type { Settings } from '../game/settings'
import { params } from '../game/sim'
import { Actors, ViewModel } from './actors'
import { EquipmentStudio } from './studio'
import type { Inspection } from '../ui/Armory'
import { Effects } from './fx'
import { worldMuzzle } from './muzzle'
import { addMap } from './world'
import { Shutters } from './shutters'
import { Operations, shutterHint } from '../game/operations'
import type { Intel } from '../game/operations'
import { CloudLayer } from './clouds'
import { FieldRenderer } from './field'
import type { FieldVisual } from './field'

export interface ShotCamera { eye: Vec3; target: Vec3; fov?: number; lineup?: boolean }
export interface FrameOptions {
  camera?: ShotCamera
  broadcast?: boolean
  volumetric?: boolean
  extraFields?: readonly FieldVisual[]
}


export type Backend = 'webgpu' | 'webgl2'
const gpuMessages = {
  'E-GPU-01': 'WebGPU is unavailable in this browser.',
  'E-GPU-02': 'No compatible GPU adapter was found.',
  'E-GPU-03': 'The graphics device could not be initialized.',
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
      // Enable timing only when available. Rendering never depends on timestamp support.
      device = adapter?.features.has('timestamp-query')
        ? await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] })
        : await adapter?.requestDevice()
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

  readonly scene = new Scene()
  private readonly viewScene = new Scene()
  private readonly camera = new PerspectiveCamera(74, 1, 0.04, 160)
  private readonly viewCamera = new PerspectiveCamera(54, 1, 0.025, 10)
  private readonly barrel = new Vector3()
  private readonly ops = new Operations()
  private readonly clouds: CloudLayer
  private readonly shutters: Shutters
  private readonly fields: FieldRenderer
  private readonly visuals: FieldVisual[] = []
  shutterHits = 0
  intel?: Intel
  private readonly actors: Actors
  private readonly effects: Effects
  private readonly model: ViewModel
  private studio?: EquipmentStudio
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  private shotAt = -Infinity
  private damageAt = -Infinity
  private blastAt = -Infinity
  private beepAt = -Infinity
  private readonly pendingShots: { counter: number; weapon: number; endpoint: Vec3; at: number }[] = []
  private width = 0
  private height = 0
  private scale = 0

  private constructor(private readonly renderer: WebGPURenderer, readonly canvas: HTMLCanvasElement,
    private readonly settings: Settings, readonly backend: Backend, private readonly device?: GPUDevice) {
    renderer.info.autoReset = false
    renderer.shadowMap.enabled = settings.shadows
    addMap(this.scene, true)
    this.shutters = new Shutters(this.scene)
    this.clouds = new CloudLayer(this.scene)
    this.fields = new FieldRenderer(this.scene)
    this.actors = new Actors(this.scene, settings, this.reduced)
    this.viewScene.add(new HemisphereLight('#dfe8f0', '#4a5560', 2.5))
    this.model = new ViewModel(this.viewScene, this.actors.kit.material)
    this.effects = new Effects(this.scene, this.viewScene, enemyHex(settings), this.reduced)
  }

  private resize(fov: number) {
    const width = Math.max(1, this.canvas.clientWidth)
    const height = Math.max(1, this.canvas.clientHeight)
    // Bound MSAA buffers on high-DPI monitors, including ultrawide displays.
    const scale = Math.min(window.devicePixelRatio, 2, Math.sqrt(8_294_400 / (width * height))) * this.settings.renderScale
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

  inspect(view: Inspection) {
    this.resize(this.settings.fov)
    this.studio ??= new EquipmentStudio(this.actors.kit, this.model)
    this.studio.draw(this.renderer, this.width, this.height, view)
  }

  get stats() {
    const { drawCalls, triangles } = this.renderer.info.render
    return { width: this.canvas.width, height: this.canvas.height, drawCalls, triangles: Math.round(triangles),
      effects: this.visuals.length, reduced: this.reduced, backend: this.backend,
      clouds: this.clouds.active, baking: this.clouds.baking, timestamps: this.device?.features.has('timestamp-query') ?? false,
      vendor: this.device?.adapterInfo?.vendor || 'undisclosed' }
  }

  /** Sample a single benchmark render pass. No queries or readbacks run during matches. */
  timeGpu(draw: () => void): Promise<number | undefined> {
    const backend = this.renderer.backend
    if (!this.device?.features.has('timestamp-query') || !('trackTimestamp' in backend)) {
      draw()
      return Promise.resolve(undefined)
    }
    // The backend exposes this option at runtime. Its type declarations only list it on construction.
    const previous = backend.trackTimestamp
    backend.trackTimestamp = true
    try {
      draw()
      return this.renderer.resolveTimestampsAsync()
    } finally {
      backend.trackTimestamp = previous
    }
  }

  resetScene() {
    this.resetShots()
    this.model.reset()
    this.actors.reset()
    this.clouds.resetTime()
    this.shutters.reset()
    this.shutterHits = 0
    this.ops.reset()
    this.effects.reset()
    this.damageAt = this.beepAt = this.blastAt = -Infinity
    this.intel = undefined
  }

  project(point: Vec3) {
    const p = new Vector3(...point).project(this.camera)
    if (p.z > 1 || p.z < -1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) return undefined
    return { left: (1 + p.x) * 50 + '%', top: (1 - p.y) * 50 + '%' }
  }

  resetShots() {
    this.pendingShots.length = 0
    this.shotAt = -Infinity
  }

  draw(view: GameView, aim: Aim, events: GameEvent[], echoes: Echo[], now: number,
    los: (from: Vec3, to: Vec3) => boolean, predictedShots: Float32Array, options: FrameOptions = {}) {
    const director = options.camera
    this.renderer.info?.reset()
    const ownSlot = view.header.localSlot
    const spectate = view.view.spectateSlot !== layout.none
    const cameraSlot = director ? layout.none : spectate ? view.view.spectateSlot : ownSlot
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
    if (director) {
      this.camera.position.set(...director.eye)
      this.camera.lookAt(...director.target)
    }
    this.actors.update(view, cameraSlot, this.settings, now - this.beepAt < 140, now, options.broadcast, director?.lineup)
    this.renderer.shadowMap.enabled = this.settings.shadows
    this.resize(director ? (director.fov ?? 58) : effectiveFov(view, this.settings))
    this.camera.updateMatrixWorld()
    // Defer first-person effects until this frame's recoil and hand pose are known.
    let localShots: { to: Vec3; impact: boolean; trail: boolean; flash: boolean }[] | undefined
    while (this.pendingShots.length && now - this.pendingShots[0].at >= 500) this.pendingShots.shift()
    if (view.header.phase === layout.phase.buy) this.resetShots()
    if (!spectate && player && player.hp > 0) {
      for (let i = 0; i < predictedShots.length; i += 5) {
        const [counter, weapon, x, y, z] = predictedShots.subarray(i, i + 5)
        if (this.pendingShots.some((shot) => shot.counter === counter)) continue
        const endpoint: Vec3 = [x, y, z]
        this.pendingShots.push({ counter, weapon, endpoint, at: now })
        localShots ??= []
        localShots.push({ to: endpoint, impact: false, trail: true, flash: true })
        this.shotAt = now
      }
    }
    for (let index = 0; index < events.length; index++) {
      const event = events[index]
      if (event.kind === kinds.shot && event.arg !== 0) {
        const shooter = view.players.find((p) => p.slot === event.slotA)
        if (!shooter) continue
        const own = event.slotA === cameraSlot
        const next = events[index + 1]
        const enemyHit = next?.slotA === event.slotA && next?.tickLo === event.tickLo &&
          (next.kind === kinds.hitBody || next.kind === kinds.hitHead)
        if (!own) {
          const origin = this.actors.muzzle(event.slotA, event.arg, this.barrel)
          if (!origin) {
            this.barrel.set(...(event.source ?? shooter.position))
            this.barrel.y += shooter.flags & layout.playerFlags.crouched ? 0.88 : 1.33
          }
          const slot = event.slotA, id = event.arg
          this.effects.shot(this.barrel, event.position, now, false, !enemyHit, true, true,
            origin ? point => this.actors.muzzle(slot, id, point) : undefined)
          continue
        }
        // Reliable Shot events arrive in order. Match each confirmation to one shot of that weapon.
        const match = event.slotA === ownSlot ? this.pendingShots.findIndex((shot) => shot.weapon === event.arg) : -1
        const predicted = match < 0 ? undefined : this.pendingShots.splice(match, 1)[0]
        const [x, y, z] = event.position
        const correction = predicted !== undefined && Math.hypot(
          x - predicted.endpoint[0], y - predicted.endpoint[1], z - predicted.endpoint[2],
        ) >= 0.12
        localShots ??= []
        localShots.push({ to: event.position, impact: !enemyHit, trail: !predicted || correction, flash: !predicted })
        if (!predicted) this.shotAt = now
      }
      if (event.kind === kinds.hitBody || event.kind === kinds.hitHead) this.effects.hit(event.position, now)
    }
    this.model.update(weapon, scoped, view, aim, now, this.shotAt, this.reduced)
    const tip = this.model.muzzle(weapon)
    if (scoped) this.barrel.set(0, 0, -0.5).applyMatrix4(this.camera.matrixWorld)
    else if (!director) worldMuzzle(tip, this.viewCamera, this.camera, this.barrel)
    if (localShots) for (const s of localShots) this.effects.shot(this.barrel, s.to, now, true, s.impact, s.trail, s.flash)
    const fields = this.visuals ?? []
    fields.length = 0
    const enemy = enemyHex(this.settings)
    this.intel = this.ops?.read(view, events, enemy, fields, options.broadcast)
    if (options.extraFields) fields.push(...options.extraFields)
    this.shutters.update(view.header.flags, now, this.reduced)
    this.shutterHits = director || spectate || options.broadcast || weapon <= 0 || view.header.phase === layout.phase.buy
      ? 0 : shutterHint(this.camera.position.toArray(), this.camera.rotation.y, this.camera.rotation.x,
        view.header.flags, fields, los)
    this.effects.update(now, tip, !scoped && !director && weapon > 0, echoes, enemy, this.camera, los,
      (position, progress) => fields.push({ kind: 'echo', color: enemy, radius: 1.2, position, progress }), this.barrel)
    this.clouds?.update(now, this.camera, this.settings.clouds, this.reduced)
    this.fields?.update(now, this.camera, fields, options.volumetric ?? this.settings.fields, this.reduced)
    this.renderer.autoClear = true
    this.renderer.render(this.scene, this.camera)
    if (director) return
    this.renderer.clearDepth()
    this.renderer.autoClear = false
    this.renderer.render(this.viewScene, this.viewCamera)
  }

  dispose() {
    this.renderer.onDeviceLost = () => {}
    this.clouds.dispose()
    this.shutters.dispose()
    this.studio?.dispose()
    this.actors.dispose()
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
