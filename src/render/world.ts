import {
  BoxGeometry, CanvasTexture, Color, DirectionalLight, Fog, HemisphereLight, InstancedMesh,
  Mesh, MeshStandardMaterial, Object3D, PlaneGeometry, SRGBColorSpace,
} from 'three/webgpu'
import type { Scene } from 'three/webgpu'
import { mapData } from '../game/sim'

function floorTexture(warn: string) {
  const [west, east, north, south] = mapData.bounds
  const unit = 48
  const canvas = document.createElement('canvas')
  const width = canvas.width = (east - west) * unit
  const height = canvas.height = (south - north) * unit
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Unable to create the map floor texture')
  ctx.fillStyle = '#555d66'
  ctx.fillRect(0, 0, width, height)
  for (const site of mapData.sites) {
    const [x0, x1, z0, z1] = site.bounds
    const x = (x0 - west) * unit
    const y = (z0 - north) * unit
    const w = (x1 - x0) * unit
    const h = (z1 - z0) * unit
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    ctx.strokeStyle = warn
    ctx.globalAlpha = 0.4
    ctx.lineWidth = 5
    ctx.beginPath()
    for (let offset = -h; offset < w; offset += unit / 2) {
      ctx.moveTo(x + offset, y + h)
      ctx.lineTo(x + offset + h, y)
    }
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.lineWidth = 8
    ctx.strokeRect(x, y, w, h)
    ctx.font = '700 170px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = warn
    ctx.fillText(site.id, x + w / 2, y + h / 2)
    ctx.restore()
  }
  ctx.strokeStyle = 'rgba(18,21,27,0.23)'
  ctx.lineWidth = 2
  ctx.beginPath()
  for (let x = unit; x < width; x += unit) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, height)
  }
  for (let y = unit; y < height; y += unit) {
    ctx.moveTo(0, y)
    ctx.lineTo(width, y)
  }
  ctx.stroke()
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

export function addMap(scene: Scene, shadows: boolean) {
  const warn = getComputedStyle(document.documentElement).getPropertyValue('--warn').trim() || '#d99a2b'
  const [west, east, north, south] = mapData.bounds
  scene.background = new Color('#333c49')
  scene.fog = new Fog('#333c49', 35, 140)
  const box = new BoxGeometry()
  const stamp = new Object3D()
  const group = [[], [], [], []] as (typeof mapData.solids)[]
  for (const solid of mapData.solids) {
    const h = solid.max[1] - solid.min[1]
    group[h >= 3 ? 0 : h >= 2 ? 1 : h > 1 ? 2 : 3].push(solid)
  }
  const colors = ['#7b848e', '#68737d', '#5e6872', '#69747e']
  const place = (mesh: InstancedMesh, i: number, x: number, y: number, z: number,
    width: number, height: number, depth: number) => {
    stamp.position.set(x, y, z)
    stamp.scale.set(width, height, depth)
    stamp.updateMatrix()
    mesh.setMatrixAt(i, stamp.matrix)
  }
  group.forEach((solids, type) => {
    const mesh = new InstancedMesh(box, new MeshStandardMaterial({ color: colors[type], roughness: 0.92 }), solids.length)
    solids.forEach(({ min: [x, y, z], max: [X, Y, Z] }, i) => {
      place(mesh, i, (x + X) / 2, (y + Y) / 2, (z + Z) / 2, X - x, Y - y, Z - z)
    })
    mesh.castShadow = shadows
    mesh.receiveShadow = shadows
    scene.add(mesh)
  })
  const edges = new InstancedMesh(box, new MeshStandardMaterial({ roughness: 0.8 }),
    4 * (group[2].length + group[3].length))
  let edge = 0
  for (const [solids, color] of [[group[2], new Color(warn)], [group[3], new Color('#eef0f4')]] as const) {
    for (const { min: [x, , z], max: [X, y, Z] } of solids) {
      const width = 0.045
      for (const side of [z + width / 2, Z - width / 2]) {
        place(edges, edge, (x + X) / 2, y, side, X - x, 0.018, width)
        edges.setColorAt(edge++, color)
      }
      for (const side of [x + width / 2, X - width / 2]) {
        place(edges, edge, side, y, (z + Z) / 2, width, 0.018, Z - z - width * 2)
        edges.setColorAt(edge++, color)
      }
    }
  }
  edges.receiveShadow = shadows
  scene.add(edges)

  const floor = new Mesh(
    new PlaneGeometry(east - west, south - north),
    new MeshStandardMaterial({ map: floorTexture(warn), roughness: 0.96 }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.set((west + east) / 2, 0, (north + south) / 2)
  floor.receiveShadow = shadows
  scene.add(floor)
  scene.add(new HemisphereLight('#dfe8f0', '#4a5560', 2.2))
  const sun = new DirectionalLight('#f2f7ff', 2.1)
  sun.position.set(-22, 38, 19)
  sun.castShadow = shadows
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -42, right: 42, top: 42, bottom: -42, near: 0.5, far: 106 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.normalBias = 0.025
  scene.add(sun)
}
