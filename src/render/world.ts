import {
  Color, DirectionalLight, DoubleSide, Fog, HemisphereLight, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, Vector2, Vector3,
} from 'three/webgpu'
import type { Material, Scene, Texture } from 'three/webgpu'
import { mapData } from '../game/sim'
import { Batch } from './yardKit'
import { gantry, ridges, skyDome, skyline } from './yardSkyline'
import { Yard } from './yardStructure'
import { yardTextures } from './yardTextures'

const sunPosition = new Vector3(-25, 35, 22)

/** Builds the static Mist Yard. Everything is merged by material and never touched again per frame. */
export function addMap(scene: Scene, shadows: boolean) {
  const textures = yardTextures()
  const yard = new Yard(mapData, textures.atlas)
  gantry(yard.steel, yard.ribs, yard.trim)

  const surface = (options: { map?: Texture; normal?: Texture; bump?: number; roughness: number; metalness?: number }) => {
    const material = new MeshStandardMaterial({
      map: options.map ?? null, normalMap: options.normal ?? null, vertexColors: true,
      roughness: options.roughness, metalness: options.metalness ?? 0,
    })
    if (options.bump) material.normalScale = new Vector2(options.bump, options.bump)
    // The renderer releases `map`; companion maps leave with their material.
    if (options.normal) material.addEventListener('dispose', () => options.normal?.dispose())
    return material
  }
  const add = (name: string, batch: Batch, material: Material, cast = false, receive = true) => {
    const mesh = new Mesh(batch.build(), material)
    mesh.name = name
    mesh.castShadow = shadows && cast
    mesh.receiveShadow = shadows && receive
    mesh.matrixAutoUpdate = false
    scene.add(mesh)
    return mesh
  }

  const steel = surface({ roughness: 0.58, metalness: 0.08 })
  const ribs = surface({ map: textures.ribs.map, normal: textures.ribs.normal, bump: 0.8, roughness: 0.66 })
  const fixtures = surface({ map: textures.marks, roughness: 0.6 })
  add('yard-floor', yard.floor, surface({ map: textures.floor.map, normal: textures.floor.normal, bump: 0.5, roughness: 0.92 }), true)
  add('yard-concrete', yard.concrete, surface({ map: textures.wall.map, normal: textures.wall.normal, bump: 0.6, roughness: 0.9 }), true)
  add('yard-cladding', yard.ribs, ribs, true)
  add('yard-steel', yard.steel, steel, true)
  add('yard-trim', yard.trim, steel)
  add('yard-fixtures', yard.fixtures, fixtures)
  // Decals and flush plates hug their wall; the bias settles them at sniper distances.
  const bias = (material: MeshStandardMaterial, amount: number) => {
    material.polygonOffset = true
    material.polygonOffsetFactor = -amount
    material.polygonOffsetUnits = -2 * amount
  }
  bias(fixtures, 1)
  const marks = surface({ map: textures.marks, roughness: 0.82 })
  marks.transparent = true
  marks.depthWrite = false
  bias(marks, 2)
  add('yard-markings', yard.marks, marks).renderOrder = 1

  const far = { steel: new Batch(), ribs: new Batch(), fixtures: new Batch() }
  skyline(far.steel, far.ribs, far.fixtures, textures.atlas)
  add('port-steel', far.steel, steel, false, false)
  add('port-cladding', far.ribs, ribs, false, false)
  add('port-fixtures', far.fixtures, fixtures, false, false)

  // Horizon passes run after the yard so most of their pixels are rejected by depth.
  add('port-ridges', ridges(), new MeshBasicMaterial({ vertexColors: true, fog: false, side: DoubleSide }), false, false).renderOrder = 2
  const sky = add('port-sky', skyDome(), new MeshBasicMaterial({ map: textures.sky, fog: false, depthWrite: false }), false, false)
  sky.renderOrder = 3
  scene.background = new Color('#cfe2ea')
  scene.fog = new Fog('#d3e3e8', 42, 235)

  scene.add(new HemisphereLight('#d6e6f6', '#c9bfae', 2.15))
  const sun = new DirectionalLight('#fff0d6', 3.35)
  sun.position.copy(sunPosition)
  sun.castShadow = shadows
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -38, right: 38, top: 36, bottom: -36, near: 0.5, far: 106 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.normalBias = 0.03
  sun.shadow.radius = 2.2
  scene.add(sun)
}
