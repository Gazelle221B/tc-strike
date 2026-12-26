import {
  Box3, CanvasTexture, Color, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial,
  PerspectiveCamera, PlaneGeometry, Scene, SRGBColorSpace, Vector3,
} from 'three/webgpu'
import type { WebGPURenderer } from 'three/webgpu'
import { layout } from '../game/layout'
import type { Inspection } from '../ui/Armory'
import { poseAction } from './cycle'
import { Operator } from './operator'
import type { Kit } from './operator'
import type { ViewModel } from './actors'

/** A photographic cyclorama and strip lights. Only the lit models share resources with the match. */
function studioBackdrop() {
  const canvas = document.createElement('canvas')
  const w = canvas.width = 1536, h = canvas.height = 1024
  const c = canvas.getContext('2d')!
  const haze = c.createRadialGradient(w * 0.52, h * 0.39, 12, w * 0.5, h * 0.5, w * 0.62)
  haze.addColorStop(0, '#45606a')
  haze.addColorStop(0.44, '#1b3442')
  haze.addColorStop(1, '#060f19')
  c.fillStyle = haze
  c.fillRect(0, 0, w, h)
  const floor = c.createLinearGradient(0, h * 0.49, 0, h * 0.97)
  floor.addColorStop(0, '#14243200')
  floor.addColorStop(0.4, '#08202b70')
  floor.addColorStop(0.46, '#5377844a')
  floor.addColorStop(0.85, '#09121eb0')
  floor.addColorStop(1, '#07121c')
  c.fillStyle = floor
  c.fillRect(0, 0, w, h)
  // A pair of raked, recessed light banks frames the orbit without localizing a specific shot.
  for (let i = 0; i < 2; i++) {
    c.save()
    c.translate(i ? 1310 : 95, -25)
    c.transform(1, 0, -0.16, 1, 0, 0)
    const gradient = c.createLinearGradient(0, 0, 0, 810)
    gradient.addColorStop(0, '#49798708')
    gradient.addColorStop(0.5, '#94cccf1a')
    gradient.addColorStop(0.95, '#94cccf01')
    c.fillStyle = gradient
    for (let j = 0; j < 3; j++) c.fillRect(55 * j, 70, 24, 750)
    c.fillRect(200, 30, 2, 840)
    c.restore()
  }
  const image = c.getImageData(0, 0, w, h)
  let seed = 101
  for (let i = 0; i < image.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const v = (seed >>> 29) - 3
    for (let k = 0; k < 3; k++) image.data[i + k] += v
  }
  c.putImageData(image, 0, 0)
  const tex = new CanvasTexture(canvas)
  tex.colorSpace = SRGBColorSpace
  return tex
}

function footShadow() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const c = canvas.getContext('2d')!
  const grad = c.createRadialGradient(64, 64, 2, 64, 64, 64)
  grad.addColorStop(0, '#02080bfa')
  grad.addColorStop(0.45, '#02080b72')
  grad.addColorStop(1, '#02080b00')
  c.fillStyle = grad
  c.fillRect(0, 0, 128, 128)
  const material = new MeshBasicMaterial({ map: new CanvasTexture(canvas), transparent: true, depthWrite: false })
  const mesh = new Mesh(new PlaneGeometry(1.42, 1.15), material)
  mesh.rotation.x = -Math.PI / 2
  return mesh
}

export class EquipmentStudio {
  private readonly stage = new Scene()
  private readonly camera = new PerspectiveCamera(24, 1, 0.01, 60)
  private readonly operator: Operator
  private readonly rack = new Group()
  private readonly floor = footShadow()
  private readonly backdrop = studioBackdrop()
  private readonly subject = new Vector3()
  private weapon = -1
  private span = new Vector3()

  constructor(kit: Kit, private readonly model: ViewModel) {
    this.operator = new Operator(kit)
    this.stage.background = this.backdrop
    this.stage.add(this.operator.root, this.rack, this.floor)
    const light = (color: number, power: number, x: number, y: number, z: number) => {
      const lamp = new DirectionalLight(new Color(color), power)
      lamp.position.set(x, y, z)
      this.stage.add(lamp)
    }
    this.stage.add(new HemisphereLight(0xe3efff, 0xbccfd9, 1.21))
    light(0xffedd6, 3.85, -2.5, 3.5, -2.9)
    light(0x79deff, 5.2, 1, 1.4, 2)
    light(0xff9369, 2.8, -1.5, 0.45, 1.7)
    light(0xb8d7f3, 1.21, 2, 1.2, -1.9)
  }

  draw(renderer: WebGPURenderer, width: number, height: number, view: Inspection) {
    if (!(view.width > 0 && view.height > 0)) return
    const { camera, rack, subject, operator } = this
    const { weapon, slot, zoom } = view
    const actor = view.subject === 'operator'
    const aspect = view.width / view.height
    let fit: number
    if (actor) {
      const { alive, def, grounded } = layout.playerFlags
      operator.displayWeapon(weapon, this.model)
      operator.pose({ position: [0, 0, 0], flags: alive | grounded | (slot < 3 ? 0 : def), slot,
        yaw: 0, pitch: 0, shotSeq: 0, weaponId: weapon }, slot < 3, 0, true)
      fit = Math.max(1.92, 1.13 / aspect)
      subject.set(-0.025, 0.887 + (1 - 1 / zoom) * 0.98, -0.047)
    } else {
      if (weapon !== this.weapon) {
        const item = this.model.unheld(weapon)
        const box = new Box3().setFromObject(item)
        box.getSize(this.span).multiplyScalar(0.001)
        box.getCenter(item.position).negate()
        rack.clear().add(item)
        rack.scale.setScalar(0.001)
        this.weapon = weapon
      }
      const action = rack.getObjectByName('action')
      const magazine = rack.getObjectByName('magazine')
      const open = weapon ? view.open : 0
      if (action instanceof Mesh) poseAction(action, weapon, open, weapon === 4 ? 0.86 * open : 0)
      const drop = (weapon === 1 ? 126 : 95) * open
      if (magazine) magazine.position.set(0, -drop, (weapon === 1 ? 26 : weapon === 3 ? -19 : 0) * open)
      fit = Math.max((this.span.y + drop / 1000 + this.span.z * 0.21) * 1.13,
        (this.span.z + (weapon === 1 ? 0.041 * open : 0)) * 1.18 / aspect)
      subject.set(0, -drop * 0.0005, 0)
    }
    rack.visible = !actor
    operator.root.visible = this.floor.visible = actor
    // Frame using the visible space between the real controls. Camera moves, model stays lit.
    const yaw = (actor ? 2.68 : -1.18) - view.yaw
    const pitch = (actor ? 0.066 : 0.18) + view.pitch
    const distance = fit * (height / view.height) / (2 * Math.tan(camera.fov * Math.PI / 360) * zoom)
    camera.position.setFromSphericalCoords(distance, Math.PI / 2 - pitch, yaw).add(subject)
    camera.lookAt(subject)
    if (!actor) camera.rotateZ(-0.105)
    camera.setViewOffset(width, height, 0, height * 0.5 - view.center, width, height)
    renderer.autoClear = true
    renderer.render(this.stage, camera)
  }

  dispose() {
    this.operator.dispose()
    this.backdrop.dispose()
    this.floor.material.map?.dispose()
    this.floor.material.dispose()
    this.floor.geometry.dispose()
  }
}
