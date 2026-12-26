import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, Euler, ExtrudeGeometry,
  Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion,
  RingGeometry, Shape, SphereGeometry, SRGBColorSpace, Vector3,
} from 'three/webgpu'
import type { Material, Scene, Texture } from 'three/webgpu'
import type { Vec3 } from '../game/layout'
import { params } from '../game/sim'
import { SHELL_RADIUS } from './rangeDrill'
import type { Drone } from './rangeDrill'
import { booth } from './rangeSim'

const tone = { ink: '#0d1722', slate: '#2c3c4a', steel: '#62727f', cream: '#f4f3ec', teal: '#56f2d2', vermilion: '#ff5837' }
const core = params.combat.headRadius
const ringTicks = 24
const droneSlots = 4
const shardCount = 72
const shardLife = 650

/** Merges coloured primitives so each prop is a single draw. */
class Parts {
  private readonly list: BufferGeometry[] = []

  add(source: BufferGeometry, color: string, [x, y, z]: Vec3 = [0, 0, 0], [rx, ry, rz]: Vec3 = [0, 0, 0]) {
    const geometry = source.index ? source.toNonIndexed() : source
    if (geometry !== source) source.dispose()
    geometry.applyMatrix4(new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromEuler(new Euler(rx, ry, rz)), new Vector3(1, 1, 1)))
    const { r, g, b } = new Color(color)
    const colors = new Float32Array(geometry.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) colors.set([r, g, b], i)
    geometry.setAttribute('color', new BufferAttribute(colors, 3))
    this.list.push(geometry)
    return this
  }

  box(color: string, min: Vec3, max: Vec3) {
    const size = max.map((value, i) => value - min[i]) as Vec3
    return this.add(new BoxGeometry(...size), color, min.map((value, i) => value + size[i] / 2) as Vec3)
  }

  build() {
    const merged = new BufferGeometry()
    for (const name of ['position', 'normal', 'color']) {
      const arrays = this.list.map((geometry) => geometry.attributes[name].array)
      const data = new Float32Array(arrays.reduce((sum, array) => sum + array.length, 0))
      let offset = 0
      for (const array of arrays) {
        data.set(array, offset)
        offset += array.length
      }
      merged.setAttribute(name, new BufferAttribute(data, 3))
    }
    for (const geometry of this.list) geometry.dispose()
    return merged
  }
}

function arc(inner: number, outer: number, depth: number, start = 0, sweep = Math.PI * 2, bevel = 0) {
  const shape = new Shape()
  const full = sweep > Math.PI * 1.99
  shape.absarc(0, 0, outer, start, start + sweep, false)
  if (full) {
    const hole = new Shape()
    hole.absarc(0, 0, inner, 0, Math.PI * 2, true)
    shape.holes.push(hole)
  } else shape.absarc(0, 0, inner, start + sweep, start, true)
  return new ExtrudeGeometry(shape, { depth, curveSegments: full ? 48 : 3, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 })
}

/** Faces +Z. The outline is exactly the shell radius and the lit core exactly an operator's head. */
function shellGeometry() {
  const parts = new Parts()
    .add(arc(SHELL_RADIUS - 0.035, SHELL_RADIUS - 0.008, 0.075, 0, Math.PI * 2, 0.008), tone.ink, [0, 0, -0.045])
    .add(new CylinderGeometry(SHELL_RADIUS - 0.03, SHELL_RADIUS - 0.09, 0.05, 32), tone.ink, [0, 0, -0.03], [Math.PI / 2, 0, 0])
    .add(new CylinderGeometry(0.2, 0.09, 0.12, 24), tone.slate, [0, 0, -0.11], [Math.PI / 2, 0, 0])
    .add(new CylinderGeometry(0.075, 0.105, 0.05, 20), tone.vermilion, [0, 0, -0.18], [Math.PI / 2, 0, 0])
    .add(arc(core + 0.006, core + 0.034, 0.045, 0, Math.PI * 2, 0.005), tone.cream, [0, 0, -0.005])
    .add(arc(core + 0.052, SHELL_RADIUS - 0.052, 0.006), tone.slate, [0, 0, -0.003])
  // Two shrouded thrusters sit behind the disc, inside its silhouette.
  for (const side of [-1, 1]) {
    parts.add(new CylinderGeometry(0.052, 0.062, 0.13, 14), tone.cream, [side * 0.2, 0, -0.13])
      .add(new CylinderGeometry(0.056, 0.056, 0.02, 14), tone.vermilion, [side * 0.2, 0.04, -0.13])
      .add(new BoxGeometry(0.15, 0.035, 0.05), tone.steel, [side * 0.1, 0, -0.12])
  }
  return parts.build()
}

/** Remaining-time ring: 24 ticks in one geometry, trimmed by draw range. */
function ringGeometry() {
  const parts = new Parts()
  const step = Math.PI * 2 / ringTicks
  for (let i = 0; i < ringTicks; i++) {
    // Empties clockwise from twelve o'clock.
    parts.add(arc(core + 0.056, SHELL_RADIUS - 0.056, 0.01, Math.PI / 2 + i * step + step * 0.14, step * 0.72), '#ffffff', [0, 0, 0.006])
  }
  return parts.build()
}

function painted(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Unable to paint the range')
  paint(ctx)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 4
  return { texture, ctx }
}

const face = '"Bahnschrift SemiCondensed", "Bahnschrift", "DIN Alternate", "Roboto Condensed", sans-serif'

interface Unit { root: Group; core: Mesh<BufferGeometry, MeshBasicMaterial>; ring: Mesh<BufferGeometry, MeshBasicMaterial>; halo: Mesh<BufferGeometry, MeshBasicMaterial> }
interface Shard { from: Vector3; velocity: Vector3; spin: Vector3; size: number; at: number }
export interface BoardText { title: string; value: string; note: string; hot?: boolean }

/** Everything the range adds to the yard. Attached to the game scene for the length of the visit. */
export class Venue {
  private readonly root = new Group()
  private readonly units: Unit[]
  private readonly shards: InstancedMesh
  private readonly shardState: (Shard | undefined)[] = Array(shardCount)
  private readonly flashes: { mesh: Mesh<BufferGeometry, MeshBasicMaterial>; at: number; size: number }[]
  private readonly geometries = new Set<BufferGeometry>()
  private readonly materials = new Set<Material>()
  private readonly textures = new Set<Texture>()
  private readonly board: CanvasRenderingContext2D
  private readonly boardTexture: CanvasTexture
  private readonly stamp = new Object3D()
  private readonly enemy = new Color()
  private readonly dim = new Color('#53636f')
  private readonly eye = new Vector3()
  private boardKey = ''
  private shard = 0
  private flash = 0
  private warm = 3

  constructor(private readonly scene: Scene, private readonly reduced: boolean) {
    this.root.name = 'live-range'
    const own = <G extends BufferGeometry, M extends Material>(geometry: G, material: M, name: string) => {
      this.geometries.add(geometry)
      this.materials.add(material)
      const mesh = new Mesh(geometry, material)
      mesh.name = name
      return mesh
    }

    const paint = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.08 })
    const glow = new MeshBasicMaterial({ color: tone.teal })
    const booths = own(this.boothGeometry(), paint, 'range-booth')
    booths.castShadow = booths.receiveShadow = true
    const [counter] = booth
    const strip = own(new Parts().box('#ffffff', [counter.min[0] + 0.1, 0.835, counter.max[2]], [counter.max[0] - 0.1, 0.86, counter.max[2] + 0.006]).build(), glow, 'range-strip')
    this.root.add(booths, strip)
    this.markDistances(own)

    const board = painted(768, 320, () => {})
    this.board = board.ctx
    this.boardTexture = board.texture
    this.textures.add(board.texture)
    const frame = own(new Parts().box(tone.ink, [18.86, 1.2, -2], [22.14, 2.68, -1.93]).box(tone.vermilion, [18.86, 2.68, -2], [22.14, 2.73, -1.92]).build(), paint, 'range-board-frame')
    const screen = own(new PlaneGeometry(3.2, 1.333), new MeshBasicMaterial({ map: board.texture, fog: false }), 'range-board')
    screen.position.set(20.5, 1.94, -1.92)
    this.root.add(frame, screen)

    const shell = shellGeometry()
    const ring = ringGeometry()
    const lens = new Parts().add(new SphereGeometry(core, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), '#ffffff', [0, 0, 0], [Math.PI / 2, 0, 0]).build()
    lens.scale(1, 1, 0.32)
    const pupil = new RingGeometry(0, core * 0.4, 20)
    const pupilMaterial = new MeshBasicMaterial({ color: '#fffdf4' })
    const halo = painted(128, 128, (ctx) => {
      const gradient = ctx.createRadialGradient(64, 64, 20, 64, 64, 64)
      gradient.addColorStop(0, '#ffffff66')
      gradient.addColorStop(0.45, '#ffffff22')
      gradient.addColorStop(1, '#ffffff00')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, 128, 128)
    }).texture
    this.textures.add(halo)
    const plane = new PlaneGeometry(1.5, 1.5)
    const lit = () => new MeshBasicMaterial({ color: '#ffffff' })
    this.units = Array.from({ length: droneSlots }, (_, slot) => {
      const body = own(shell, paint, 'shell')
      body.castShadow = true
      const eye = own(lens, lit(), 'core')
      eye.position.z = 0.012
      const dot = own(pupil, pupilMaterial, 'pupil')
      dot.position.z = 0.012 + core * 0.33
      const time = own(ring.clone(), lit(), 'ring')
      const aura = own(plane, new MeshBasicMaterial({ map: halo, transparent: true, blending: AdditiveBlending, depthWrite: false }), 'halo')
      aura.position.z = -0.22
      const root = new Group()
      root.name = 'drone-' + slot
      root.add(body, eye, dot, time, aura)
      this.root.add(root)
      return { root, core: eye, ring: time, halo: aura }
    })
    ring.dispose()

    this.shards = new InstancedMesh(new BoxGeometry(0.09, 0.05, 0.02), new MeshStandardMaterial({ roughness: 0.5 }), shardCount)
    this.geometries.add(this.shards.geometry)
    this.materials.add(this.shards.material as Material)
    this.shards.frustumCulled = false
    for (let i = 0; i < shardCount; i++) this.shards.setColorAt(i, this.enemy)
    this.root.add(this.shards)

    const wave = new RingGeometry(0.9, 1, 48)
    this.flashes = Array.from({ length: 4 }, () => {
      const mesh = own(wave, new MeshBasicMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending }), 'flash')
      this.root.add(mesh)
      return { mesh, at: -Infinity, size: 1 }
    })
    scene.add(this.root)
  }

  private boothGeometry() {
    const parts = new Parts()
    const [counter, rail] = booth
    const [x0, , z0] = counter.min
    const [x1, top, z1] = counter.max
    parts.box(tone.slate, [x0, 0, z0 + 0.03], [x1, top - 0.045, z1 - 0.03])
      .box(tone.cream, [x0, top - 0.045, z0], [x1, top, z1])
      .box(tone.vermilion, [x0, top - 0.115, z0 + 0.012], [x1, top - 0.06, z0 + 0.03])
      .box(tone.ink, [x0, 0, z1 - 0.03], [x1, 0.12, z1])
    for (let x = x0; x < x1 - 0.1; x += 2) {
      parts.box(tone.ink, [x, 0.12, z1 - 0.03], [x + 0.06, top - 0.045, z1])
        .box(tone.steel, [x + 0.42, 0.3, z1 - 0.03], [x + 1.64, 0.68, z1 - 0.012])
        .box(tone.ink, [x + 0.86, 0.46, z1 - 0.012], [x + 1.2, 0.52, z1])
        // Rubber mats where magazines and elbows land.
        .box(tone.ink, [x + 0.34, top - 0.002, z0 + 0.06], [x + 1.72, top + 0.004, z1 - 0.06])
    }
    const [rx0, , rz0] = rail.min
    const [rx1, rTop, rz1] = rail.max
    parts.box(tone.vermilion, [rx0, rTop - 0.1, rz0], [rx1, rTop, rz1]).box(tone.slate, [rx0, 0, rz0 + 0.05], [rx1, rTop - 0.1, rz1 - 0.05])
    return parts.build()
  }

  private markDistances(own: <G extends BufferGeometry, M extends Material>(geometry: G, material: M, name: string) => Mesh<G, M>) {
    for (const meters of [5, 10, 15]) {
      const { texture } = painted(1024, 128, (ctx) => {
        ctx.fillStyle = tone.cream
        ctx.fillRect(0, 8, 1024, 9)
        for (let x = 0; x < 1024; x += 128) ctx.fillRect(x, 8, 5, 26)
        ctx.font = '700 92px ' + face
        ctx.textBaseline = 'top'
        // Repeated, because the crate always covers part of the lane.
        for (const x of [60, 700]) ctx.fillText(meters + ' m', x, 34)
      })
      this.textures.add(texture)
      const mark = own(new PlaneGeometry(8, 1), new MeshBasicMaterial({
        map: texture, transparent: true, opacity: 0.78, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
      }), 'range-mark-' + meters)
      mark.rotation.x = -Math.PI / 2
      mark.position.set(22, 0.012, booth[0].min[2] - meters + 0.45)
      mark.renderOrder = 1
      this.root.add(mark)
    }
  }

  /** The big screen on the gate wall. Repaints only when its text changes. */
  write({ title, value, note, hot = false }: BoardText) {
    const key = title + value + note + hot
    if (key === this.boardKey) return
    this.boardKey = key
    const ctx = this.board
    ctx.fillStyle = '#08111a'
    ctx.fillRect(0, 0, 768, 320)
    ctx.fillStyle = hot ? tone.vermilion : tone.teal
    ctx.fillRect(0, 0, 14, 320)
    ctx.font = '700 58px ' + face
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    ctx.fillText(title.toUpperCase(), 44, 72)
    ctx.textAlign = 'right'
    ctx.fillStyle = '#b3bec6'
    ctx.fillText(note, 738, 72)
    ctx.textAlign = 'left'
    ctx.fillStyle = tone.cream
    ctx.font = '700 236px ' + face
    ctx.fillText(value, 34, 290, 700)
    this.boardTexture.needsUpdate = true
  }

  /** Breaks a drone apart where it was hit. */
  shatter(position: Vec3, shot: Vec3, eye: Vec3, cored: boolean, now: number) {
    const push = new Vector3(...shot).sub(new Vector3(...eye)).normalize()
    const flash = this.flashes[this.flash++ % this.flashes.length]
    flash.at = now
    flash.size = cored ? 1.25 : 0.8
    flash.mesh.position.set(...position)
    flash.mesh.material.color.set(cored ? tone.cream : this.enemy)
    if (this.reduced) return
    const count = cored ? 18 : 12
    for (let i = 0; i < count; i++) {
      const angle = i / count * Math.PI * 2 + Math.random() * 0.4
      const out = 0.12 + Math.random() * 0.2
      const from = new Vector3(Math.cos(angle) * out, Math.sin(angle) * out, 0).add(new Vector3(...position))
      const speed = 1.6 + Math.random() * 2.2
      const index = this.shard++ % shardCount
      this.shardState[index] = {
        from, at: now, size: 0.6 + Math.random() * 1.1,
        velocity: new Vector3(Math.cos(angle) * speed, Math.sin(angle) * speed + 1.1, 0).addScaledVector(push, 1.4 + Math.random() * 2.4),
        spin: new Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(0.03),
      }
      this.shards.setColorAt(index, i % 3 === 0 ? this.enemy : new Color(i % 3 === 1 ? tone.ink : tone.cream))
    }
    if (this.shards.instanceColor) this.shards.instanceColor.needsUpdate = true
  }

  clear() {
    this.shardState.fill(undefined)
    for (const flash of this.flashes) flash.at = -Infinity
  }

  /** `alpha` is the share of a simulation tick that has already elapsed. */
  frame(drones: readonly Drone[], time: number, alpha: number, eye: Vec3, enemy: string, now: number) {
    this.enemy.set(enemy)
    this.eye.set(...eye)
    // The first frames draw every part once, far too small to see, so nothing compiles during a run.
    const warming = this.warm > 0
    if (warming) this.warm--
    for (const [slot, unit] of this.units.entries()) {
      const drone = drones.find((d) => d.slot === slot)
      unit.root.visible = Boolean(drone) || warming
      if (!drone) {
        unit.root.position.set(22, 1, 8)
        unit.root.scale.setScalar(1e-4)
        continue
      }
      const [bx, by, bz] = drone.before
      const [x, y, z] = drone.position
      const hover = this.reduced ? 0 : Math.sin(now / 260 + drone.id * 2.1) * 0.008
      unit.root.position.set(bx + (x - bx) * alpha, by + (y - by) * alpha + hover, bz + (z - bz) * alpha)
      unit.root.scale.setScalar(1)
      unit.root.lookAt(this.eye)
      if (!this.reduced) unit.root.rotateZ(Math.max(-0.3, Math.min(0.3, (bx - x) * 7)))
      const leaving = drone.phase === 'leave'
      const left = drone.seen === undefined ? 1 : 1 - (time - drone.seen) / drone.window
      unit.core.material.color.copy(leaving ? this.dim : this.enemy)
      unit.halo.visible = !leaving
      unit.halo.material.color.copy(this.enemy)
      unit.ring.visible = !leaving
      // Late in the window the ring turns white, so urgency does not rest on hue alone.
      unit.ring.material.color.set(left < 0.3 ? '#fffdf4' : enemy)
      const total = unit.ring.geometry.attributes.position.count
      unit.ring.geometry.setDrawRange(0, total / ringTicks * Math.max(0, Math.min(ringTicks, Math.ceil(left * ringTicks))))
    }
    for (const flash of this.flashes) {
      const t = (now - flash.at) / 260
      flash.mesh.visible = t < 1 || warming
      if (!flash.mesh.visible) continue
      const life = Math.min(1, t)
      flash.mesh.scale.setScalar(warming ? 1e-4 : this.reduced ? 0.5 : flash.size * (0.25 + 0.75 * (1 - (1 - life) ** 3)))
      flash.mesh.material.opacity = 0.9 * (1 - life)
      flash.mesh.lookAt(this.eye)
    }
    let alive = 0
    for (let i = 0; i < shardCount; i++) {
      const shard = this.shardState[i]
      const t = shard ? (now - shard.at) / 1000 : Infinity
      if (shard && t * 1000 < shardLife) {
        this.stamp.position.copy(shard.from).addScaledVector(shard.velocity, t)
        this.stamp.position.y = Math.max(0.03, this.stamp.position.y - 4.9 * t * t)
        this.stamp.rotation.set(shard.spin.x * (now - shard.at), shard.spin.y * (now - shard.at), shard.spin.z * (now - shard.at))
        this.stamp.scale.setScalar(shard.size * (1 - (t * 1000 / shardLife) ** 3))
        alive++
      } else {
        this.stamp.position.set(22, 1, 8)
        this.stamp.scale.setScalar(0)
      }
      this.stamp.updateMatrix()
      this.shards.setMatrixAt(i, this.stamp.matrix)
    }
    this.shards.visible = alive > 0 || warming
    this.shards.instanceMatrix.needsUpdate = this.shards.visible
  }

  dispose() {
    this.scene.remove(this.root)
    this.shards.dispose()
    for (const texture of this.textures) texture.dispose()
    for (const material of this.materials) material.dispose()
    for (const geometry of this.geometries) geometry.dispose()
  }
}
