import {
  AdditiveBlending, BoxGeometry, CanvasTexture, Color, InstancedMesh, Mesh, MeshBasicMaterial,
  Object3D, PointLight, Quaternion, RingGeometry, SphereGeometry, Sprite, SpriteMaterial, Vector3,
} from 'three/webgpu'
import type { PerspectiveCamera, Scene } from 'three/webgpu'
import { mapData } from '../game/sim'
import type { Echo } from '../game/session'
import type { Vec3 } from '../game/layout'

const vertical = new Vector3(0, 1, 0)
const normal = new Vector3(0, 0, 1)
const sparksPerHit = 4
const tracerCount = 64
const decalCount = 128
const tracerLife = 60
const sparkLife = 140

interface Emitter { update: (point: Vector3) => void; origin: Vector3 }
interface Tracer { from: Vector3; to: Vector3; time: number; local: boolean }
interface Impact { position: Vector3; surface?: Vector3; time: number }
interface Burst { position: Vector3; time: number; color: Color }

function surfaceNormal([x, y, z]: Vec3) {
  if (Math.abs(y) <= 0.011) return vertical.clone()
  const point = [x, y, z]
  for (const { min, max } of mapData.solids) {
    if (!point.every((value, i) => value >= min[i] - 0.011 && value <= max[i] + 0.011)) continue
    for (const [edge, sign] of [[min, -1], [max, 1]] as const) {
      const axis = point.findIndex((value, i) => Math.abs(value - edge[i]) <= 0.011)
      if (axis >= 0) return new Vector3().setComponent(axis, sign)
    }
  }
  return undefined
}

function flashTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Unable to create a muzzle flash texture')
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16)
  gradient.addColorStop(0, '#fff8d9')
  gradient.addColorStop(0.3, '#ffb44bd9')
  gradient.addColorStop(1, '#ff852700')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 32, 32)
  return new CanvasTexture(canvas)
}

export class Effects {
  private readonly tracer = new InstancedMesh(new BoxGeometry(),
    new MeshBasicMaterial({ color: '#ffdf9d', fog: false }), tracerCount)
  private readonly decals: Mesh<RingGeometry, MeshBasicMaterial>[]
  private readonly particles = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial({ fog: false }), tracerCount * sparksPerHit)
  private readonly traces: (Tracer | undefined)[] = new Array(tracerCount)
  private readonly impacts: (Impact | undefined)[] = new Array(decalCount)
  private readonly bursts: (Burst | undefined)[] = new Array(tracerCount)
  private readonly flash = new Sprite(new SpriteMaterial({
    map: flashTexture(), blending: AdditiveBlending, depthWrite: false,
  }))
  private readonly light = new PointLight('#ffc978', 0, 2, 2)
  private readonly stamp = new Object3D()
  private readonly direction = new Vector3()
  private readonly start = new Vector3()
  private readonly alignment = new Quaternion()
  private traceIndex = 0
  private impactIndex = 0
  private burstIndex = 0
  private flashAt = -Infinity
  private readonly enemy: Color
  private readonly echoes: Mesh<RingGeometry, MeshBasicMaterial>[]
  private readonly explosion = new Mesh(new SphereGeometry(1, 24, 16),
    new MeshBasicMaterial({ color: '#fff', transparent: true, depthWrite: false, fog: false }))
  private readonly remoteFlashes: { sprite: Sprite; at: number; emitter?: Emitter }[]
  private remoteIndex = 0
  private explosionAt = -Infinity

  constructor(scene: Scene, viewScene: Scene, enemyColor: string, private readonly reduced: boolean) {
    this.enemy = new Color(enemyColor)
    this.tracer.frustumCulled = this.particles.frustumCulled = false
    this.tracer.count = this.particles.count = 0
    scene.add(this.tracer, this.particles)
    const ring = new RingGeometry(0.025, 0.042, 14)
    this.decals = Array.from({ length: decalCount }, () => {
      const mesh = new Mesh(ring, new MeshBasicMaterial({ color: '#252a31' }))
      mesh.visible = false
      scene.add(mesh)
      return mesh
    })
    const echoRing = new RingGeometry(0.86, 1, 40)
    this.echoes = Array.from({ length: 64 }, () => {
      const mesh = new Mesh(echoRing, new MeshBasicMaterial({
        color: this.enemy, depthWrite: false, transparent: true, fog: false,
      }))
      mesh.rotation.x = -Math.PI / 2
      mesh.renderOrder = 10
      mesh.visible = false
      scene.add(mesh)
      return mesh
    })
    this.explosion.visible = false
    scene.add(this.explosion)
    this.remoteFlashes = Array.from({ length: 12 }, () => {
      const sprite = new Sprite(this.flash.material)
      sprite.scale.setScalar(0.51)
      sprite.visible = false
      scene.add(sprite)
      return { sprite, at: -Infinity }
    })
    this.flash.scale.setScalar(0.2)
    this.flash.visible = false
    viewScene.add(this.flash, this.light)
  }

  shot(from: Vector3, position: Vec3, now: number, local: boolean, worldHit: boolean, trail = true, flash = trail,
    follow?: (point: Vector3) => void) {
    const to = new Vector3(...position)
    const origin = trail ? from.clone() : undefined
    if (origin) this.traces[this.traceIndex++ % tracerCount] = { from: origin, to, time: now, local }
    const surface = worldHit ? surfaceNormal(position) : undefined
    if (surface) {
      // A persistent wall decal would float in the aperture after the shutter gives way.
      const panel = mapData.shutters?.some(({ min, max }) =>
        position.every((v, i) => v >= min[i] - .012 && v <= max[i] + .012))
      if (!panel) this.impacts[this.impactIndex++ % decalCount] = { position: to, surface, time: now }
      this.burst(to, now, new Color('#ffd49b'))
    }
    if (local) {
      if (flash) this.flashAt = now
    } else {
      const flash = this.remoteFlashes[this.remoteIndex++ % this.remoteFlashes.length]
      flash.sprite.position.copy(from)
      flash.emitter = follow && origin ? { update: follow, origin } : undefined
      flash.at = now
    }
  }

  explode(position: Vec3, now: number) {
    this.explosionAt = now
    this.explosion.position.set(...position)
  }

  hit(position: Vec3, now: number) {
    this.burst(new Vector3(...position), now, this.enemy)
  }

  reset() {
    this.flashAt = this.explosionAt = -Infinity
    this.traces.fill(undefined)
    this.impacts.fill(undefined)
    this.bursts.fill(undefined)
    for (const flash of this.remoteFlashes) flash.at = -Infinity
  }

  private burst(position: Vector3, time: number, color: Color) {
    this.bursts[this.burstIndex++ % tracerCount] = { position, time, color }
  }

  update(now: number, muzzle: Vector3, showFlash: boolean, echoes: Echo[], enemyColor: string,
    camera: PerspectiveCamera, los: (from: Vec3, to: Vec3) => boolean, groundEcho?: (position: Vec3, progress: number) => void, localMuzzle?: Vector3) {
    this.enemy.set(enemyColor)
    const eye = camera.position.toArray()
    let ring = 0
    for (const echo of echoes) {
      if (!echo.enemy || ring === this.echoes.length) continue
      const progress = Math.max(0, Math.min(1, (now - echo.at) / 900))
      const [x, y, z] = echo.position
      const beacon: Vec3 = [x, y + 1.05, z]
      const direct = los(eye, beacon)
      if (direct && groundEcho) { groundEcho(echo.position, progress); continue }
      const mesh = this.echoes[ring++]
      const radius = this.reduced ? 0.8 : Math.max(0.03, progress * 1.2)
      if (direct) {
        mesh.position.set(x, y + 0.016, z)
        mesh.rotation.set(-Math.PI / 2, 0, 0)
        mesh.scale.setScalar(radius)
      } else {
        mesh.position.set(...beacon)
        mesh.quaternion.copy(camera.quaternion)
        const minimum = mesh.position.distanceTo(camera.position) * 0.038
        mesh.scale.setScalar(Math.max(radius, 0.36, minimum))
      }
      if (mesh.material.depthTest !== direct) {
        mesh.material.depthTest = direct
        mesh.material.needsUpdate = true
      }
      mesh.material.color.copy(this.enemy)
      mesh.material.opacity = this.reduced ? 0.75 : 0.9 * (1 - progress)
      mesh.visible = true
    }
    for (; ring < this.echoes.length; ring++) this.echoes[ring].visible = false
    const blast = (now - this.explosionAt) / 480
    this.explosion.visible = blast < 1
    if (this.explosion.visible) {
      this.explosion.scale.setScalar(this.reduced ? 2.6 : 0.12 + 13 * blast)
      this.explosion.material.opacity = this.reduced ? 0.5 : 0.94 * (1 - blast)
    }
    for (const flash of this.remoteFlashes) {
      flash.sprite.visible = now - flash.at < 50
      if (now - flash.at >= tracerLife) flash.emitter = undefined
      if (flash.emitter) {
        flash.emitter.update(flash.emitter.origin)
        flash.sprite.position.copy(flash.emitter.origin)
      }
    }
    let lines = 0
    for (const trace of this.traces) {
      if (!trace || now - trace.time >= tracerLife) continue
      // A short-lived local streak remains attached as recoil moves the viewmodel.
      // The far endpoint is the simulation's unchanged hit position.
      if (trace.local && showFlash && localMuzzle) trace.from.copy(localMuzzle)
      const start = this.start.copy(trace.from)
      let width = trace.local ? 0.003 : 0.018
      if (trace.local) {
        // When standing flush against cover, draw the near end in front of the
        // wall on the same screen ray. Keep the impact and apparent width fixed.
        const endDepth = -this.direction.copy(trace.to).applyMatrix4(camera.matrixWorldInverse).z
        if (endDepth <= camera.near) continue
        const depth = -this.direction.copy(start).applyMatrix4(camera.matrixWorldInverse).z
        if (depth > endDepth * 0.85) {
          const factor = Math.max(camera.near, endDepth * 0.85) / depth
          start.lerp(camera.position, 1 - factor)
          width *= factor
        }
      }
      const length = this.direction.subVectors(trace.to, start).length()
      if (length === 0) continue
      this.stamp.quaternion.copy(this.alignment.setFromUnitVectors(vertical, this.direction.divideScalar(length)))
      this.stamp.position.copy(start).lerp(trace.to, 0.5)
      this.stamp.scale.set(width, length, width)
      this.stamp.updateMatrix()
      this.tracer.setMatrixAt(lines++, this.stamp.matrix)
    }
    this.tracer.count = lines
    this.tracer.instanceMatrix.needsUpdate = lines > 0
    this.decals.forEach((decal, i) => {
      const impact = this.impacts[i]
      decal.visible = !!impact && now - impact.time < 8000
      if (!decal.visible || !impact?.surface) return
      decal.position.copy(impact.position).addScaledVector(impact.surface, 0.009)
      decal.quaternion.setFromUnitVectors(normal, impact.surface)
    })
    let particles = 0
    this.stamp.quaternion.identity()
    for (const burst of this.bursts) {
      if (!burst || now - burst.time >= sparkLife) continue
      const progress = (now - burst.time) / sparkLife
      for (let i = 0; i < sparksPerHit; i++) {
        const angle = i * Math.PI / 2 + burst.time / 17
        const travel = this.reduced ? 0.07 : progress * 0.21
        this.stamp.position.copy(burst.position).add(this.direction.set(Math.cos(angle) * travel,
          0.045 + travel * (1 - progress), Math.sin(angle) * travel))
        this.stamp.scale.setScalar(0.028)
        this.stamp.updateMatrix()
        this.particles.setMatrixAt(particles, this.stamp.matrix)
        this.particles.setColorAt(particles++, burst.color)
      }
    }
    this.particles.count = particles
    this.particles.instanceMatrix.needsUpdate = particles > 0
    if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = particles > 0
    this.flash.visible = showFlash && now - this.flashAt < 50
    this.flash.position.copy(muzzle)
    this.light.position.copy(muzzle)
    this.light.intensity = this.flash.visible && !this.reduced ? 2.5 : 0
  }
}
