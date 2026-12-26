import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, MeshStandardNodeMaterial,
  RepeatWrapping, Texture,
} from 'three/webgpu'
import {
  attribute, dot, float, max, min, mix, normalMap, normalView, positionViewDirection, reflect, smoothstep,
  texture, uv, vec2, vec3, vec4,
} from 'three/tsl'

/** One repeatable surface sheet. R = grain, G = ripstop weave, B = abrasion, A = brush direction. */
function grainSheet() {
  const size = 512
  const data = new Uint8Array(size * size * 4)
  let seed = 176715
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  const stripe = Float32Array.from({ length: size }, random)
  const speckle = Float32Array.from({ length: size * size }, random)
  const idx = (x: number, y: number) => (y & 511) * size + (x & 511)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = idx(x, y), r = speckle[i]
      const side = ((x >> 2) ^ (y >> 2)) & 1
      const weave = (side ? x : y) & 3
      const thread = (weave === 0 ? 40 : weave === 3 ? 93 : 188) + (r - 0.5) * 56
      const stitch = (x & 31) < 2 || (y & 31) < 2
      data[4 * i] = 12 + 148 * r + 55 * speckle[idx(x - 1, y)] + 37 * speckle[idx(x, y + 1)]
      data[4 * i + 1] = stitch ? thread * 0.58 + 77 : thread
      data[4 * i + 3] = 164 * stripe[y] + 45 * r + 40 * speckle[idx(x >> 1, y)]
    }
  }
  // Hairline scratches and pitting. Wrap, so even on the barrel they have no seams.
  for (let i = 0; i < 1220; i++) {
    const x = random() * size, y = random() * size, a = random() * 6.283
    const dx = Math.cos(a), dy = Math.sin(a) * 0.54
    const length = 1 + random() ** 7 * 49
    const depth = 40 + random() * 189
    for (let j = 0; j < length; j++) {
      const p = 4 * idx(Math.floor(x + j * dx), Math.floor(y + j * dy)) + 2
      data[p] = Math.max(data[p], depth * (0.4 + 0.6 * random()))
    }
  }
  const map = new DataTexture(data, size, size)
  map.name = 'EP / brushed metal & ripstop'
  map.wrapS = map.wrapT = RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.anisotropy = 2
  map.needsUpdate = true
  return map
}

/** Broad wear and broken, two-tone field dye at a separate frequency from the threads. */
function patinaSheet() {
  const data = new Uint8Array(256 * 256 * 4)
  let seed = 70
  const noise = Float32Array.from({ length: 256 ** 2 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  })
  const blend = (a: number, b: number, t: number) => a + t * (b - a)
  function value(x: number, y: number, step: number) {
    const u = Math.floor(x / step) * step, v = Math.floor(y / step) * step
    const du = (x - u) / step, dv = (y - v) / step
    const at = (i: number, j: number) => noise[(i & 255) + (j & 255) * 256]
    return blend(blend(at(u, v), at(u + step, v), du), blend(at(u, v + step), at(u + step, v + step), du), dv)
  }
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const i = (256 * y + x) * 4
    const j = x - x % 2, k = y - y % 2
    const mottling = value(x, y, 32) * .42 + value(x, y, 8) * .34 + value(x, y, 2) * .24
    const blocks = value(j, k * 2, 32) * .52 + value(j, k, 8) * .31 + value(j, k, 4) * .17
    data[i] = mottling * 255
    data[i + 1] = blocks < .33 ? 32 : blocks < .48 ? 73 : blocks < .61 ? 157 : 245
    data[i + 2] = value(x, y, 4) * 255
    data[i + 3] = 255
  }
  const map = new DataTexture(data, 256, 256)
  map.name = 'EP / worn coating & field dye'
  map.wrapS = map.wrapT = RepeatWrapping
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}

function typeSheet() {
  if (typeof document === 'undefined') return new Texture()
  const canvas = document.createElement('canvas')
  canvas.width = 768
  canvas.height = 384
  const ctx = canvas.getContext('2d')!
  ctx.font = '900 59px "Arial Narrow", "Roboto Condensed", sans-serif'
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (let i = 1; i <= 94; i++) {
    ctx.fillText(String.fromCharCode(i + 32), (i % 16 + 0.5) * 48, (Math.floor(i / 16) + 0.52) * 64, 40)
  }
  const map = new CanvasTexture(canvas)
  map.name = 'EP / arsenal lettering'
  map.anisotropy = 4
  return map
}

/** Per-part PBR without extra draw calls. The skinned uniform and rigid parts share the same layout. */
export function fieldFinish() {
  const sheet = grainSheet(), alphabet = typeSheet(), patina = patinaSheet()
  const material = new MeshStandardNodeMaterial({ vertexColors: true, fog: false, alphaTest: 0.29 })
  material.name = 'EP / field kit'
  const surface = attribute('epSurface', 'vec4')
  const color = attribute('color', 'vec3')
  const grain = texture(sheet, uv())
  const text = texture(alphabet, uv())
  const metalEdge = attribute('epEdges', 'vec4').mul(655.35)
  const border = min(min(metalEdge.x, metalEdge.y), min(metalEdge.z, metalEdge.w))
  const worn = texture(patina, uv().mul(0.73))
  const band = smoothstep(0, 0.06, surface.b).oneMinus()
  const cloth = smoothstep(0.115, 0.16, surface.b).oneMinus().mul(band.oneMinus())
  const hard = smoothstep(0.36, 0.46, surface.b)
  const glass = smoothstep(0.60, 0.64, surface.b).mul(smoothstep(0.69, 0.73, surface.b).oneMinus())
  const light = smoothstep(0.73, 0.76, surface.b).mul(smoothstep(0.82, 0.87, surface.b).oneMinus())
  const print = smoothstep(0.91, 0.94, surface.b)
  const coating = hard.mul(glass.oneMinus()).mul(print.oneMinus()).mul(light.oneMinus())
  const polish = smoothstep(0.05, 1.22, border).oneMinus().mul(coating)
  const chip = smoothstep(0.42, 0.66, worn.r.add(grain.r.sub(0.5).mul(0.44))).mul(polish)
  const abrasion = grain.b.mul(0.48).mul(coating).add(chip.mul(0.75))
  const dye = texture(patina, uv().mul(0.195)).g.sub(0.46).mul(cloth).mul(0.84)
  const rough = surface.r.add(grain.r.sub(0.5).mul(0.19)).sub(abrasion.mul(0.17)).clamp(0.12, 0.99)
  const relief = mix(grain.r, grain.g, cloth).sub(0.5)
  const lightness = relief.mul(mix(0.235, 0.68, cloth)).add(dye).add(1)
    .add(worn.r.sub(0.5).mul(0.45)).add(polish.mul(0.16)).mul(surface.a)
  const grit = mix(0.052, 0.24, cloth).mul(glass.oneMinus()).mul(print.oneMinus())
  material.colorNode = vec4(vec3(lightness), mix(1, text.a, print))
  material.metalnessNode = surface.g.add(chip.mul(0.16))
  material.roughnessNode = rough
  material.normalNode = normalMap(vec3(grain.r, mix(grain.a, grain.g, cloth), 1), vec2(grit, grit))
  // Compact environment reflection for optics and the edge of blued steel. The horizon rolls
  // with the glass independently of any weapon movement, with no cubemap pass or scene copies.
  const eye = positionViewDirection
  const ray = reflect(eye.negate(), normalView)
  const grazing = float(1).sub(dot(eye, normalView).saturate()).pow(3)
  const horizon = ray.y.add(ray.x.mul(0.17))
  const sky = smoothstep(-0.13, 0.34, horizon)
  const strip = smoothstep(0.001, 0.064, horizon.sub(0.21).abs()).oneMinus()
  const bank = smoothstep(0.02, 0.13, ray.x.add(ray.y.mul(0.19)).add(0.55).abs()).oneMinus()
  const sun = max(0, dot(ray, vec3(-0.52, 0.38, 0.765))).pow(18)
  // Two long overhead luminaires travel independently over curved glass.
  const low = smoothstep(0.004, 0.095, horizon.add(0.31).abs()).oneMinus()
  const ribbon = smoothstep(0.012, 0.10, ray.x.sub(ray.y.mul(0.4)).sub(0.36).abs()).oneMinus()
  const optic = mix(vec3(0.002, 0.008, 0.019), vec3(0.013, 0.157, 0.214), sky)
    .add(vec3(0.014, 0.082, 0.096).mul(low)).add(vec3(0.05, 0.125, 0.135).mul(ribbon))
    .add(vec3(0.022, 0.158, 0.178).mul(strip)).add(vec3(0.15, 0.21, 0.22).mul(grazing))
    .add(vec3(0.5, 0.38, 0.23).mul(sun)).add(vec3(0.034, 0.18, 0.22).mul(bank).mul(sky))
    .add(vec3(0.006, 0.029, 0.044))
  const sheen = vec3(0.48, 0.69, 0.83).mul(grazing.mul(0.072).add(sun.mul(0.079)))
    .mul(rough.oneMinus()).add(vec3(0.022, 0.028, 0.037).mul(sky).mul(surface.g))
  const clearCoat = vec3(0.19, 0.225, 0.245).mul(bank.mul(0.16).add(strip.mul(0.11))).mul(surface.g)
  material.emissiveNode = sheen.add(clearCoat).add(optic.mul(glass)).add(color.mul(light).mul(1.12))
    .add(vec3(0.12, 0.128, 0.139).mul(abrasion)).add(vec3(0.032, 0.043, 0.051).mul(polish))
    .mul(surface.a).add(color.mul(band).mul(0.32))
  material.addEventListener('dispose', () => {
    sheet.dispose()
    alphabet.dispose()
    patina.dispose()
  })
  return material
}
