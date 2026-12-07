import {
  AdditiveBlending, BoxGeometry, CanvasTexture, Color, InstancedMesh, Mesh, MeshBasicMaterial,
  Object3D, PointLight, Quaternion, RingGeometry, Sprite, SpriteMaterial, Vector3,
} from 'three/webgpu'
import type { Scene } from 'three/webgpu'
import { mapData } from '../game/sim'
import type { Vec3 } from '../game/layout'

const vertical = new Vector3(0, 1, 0)
const normal = new Vector3(0, 0, 1)
const sparksPerHit = 4
const tracerCount = 64
const decalCount = 128
const tracerLife = 60
const sparkLife = 140

interface Tracer { from: Vector3; to: Vector3; time: number }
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
  private readonly alignment = new Quaternion()
  private traceIndex = 0
  private impactIndex = 0
  private burstIndex = 0
  private flashAt = -Infinity
  private readonly enemy: Color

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
    this.flash.scale.setScalar(0.2)
    this.flash.visible = false
    viewScene.add(this.flash, this.light)
  }

  shot(from: Vector3, position: Vec3, now: number, local: boolean, worldHit: boolean) {
    const to = new Vector3(...position)
    this.traces[this.traceIndex++ % tracerCount] = { from, to, time: now }
    const surface = worldHit ? surfaceNormal(position) : undefined
    if (surface) {
      this.impacts[this.impactIndex++ % decalCount] = { position: to, surface, time: now }
      this.burst(to, now, new Color('#ffd49b'))
    }
    if (local) this.flashAt = now
  }

  hit(position: Vec3, now: number) {
    this.burst(new Vector3(...position), now, this.enemy)
  }

  private burst(position: Vector3, time: number, color: Color) {
    this.bursts[this.burstIndex++ % tracerCount] = { position, time, color }
  }

  update(now: number, muzzle: Vector3, showFlash: boolean) {
    let lines = 0
    for (const trace of this.traces) {
      if (!trace || now - trace.time >= tracerLife) continue
      const length = this.direction.subVectors(trace.to, trace.from).length()
      if (length === 0) continue
      this.stamp.quaternion.copy(this.alignment.setFromUnitVectors(vertical, this.direction.divideScalar(length)))
      this.stamp.position.copy(trace.from).lerp(trace.to, 0.5)
      this.stamp.scale.set(0.018, length, 0.018)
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
