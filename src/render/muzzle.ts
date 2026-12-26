import { Vector3 } from 'three/webgpu'
import type { PerspectiveCamera } from 'three/webgpu'

/** Match a viewmodel point's screen position through the world camera at the same forward depth. */
export function worldMuzzle(point: Vector3, view: PerspectiveCamera, world: PerspectiveCamera, out = new Vector3()) {
  out.copy(point).applyMatrix4(view.matrixWorldInverse)
  const depth = -out.z
  out.applyMatrix4(view.projectionMatrix)
  // Use a point inside both WebGPU and WebGL clip volumes. Resolve depth in
  // camera space, where the forward axis is always -Z, even under recoil.
  out.z = 0.5
  out.applyMatrix4(world.projectionMatrixInverse)
  return out.multiplyScalar(-depth / out.z).applyMatrix4(world.matrixWorld)
}
