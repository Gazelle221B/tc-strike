// A periodic slab in sun space. Each vertical column follows the yard light
// so a top-down sweep gives every voxel its optical depth.
const size = 512
const area = size * size
const layers = 32
const base = 153
const step = 1.05
const extinctionRate = 0.19
const density = new Uint8Array(area * layers)
const light = new Uint8Array(area * layers)

const saturate = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => x * x * (3 - 2 * x)
const mix = (a: number, b: number, t: number) => a + t * (b - a)

// Smooth tileable value noise, seeded independently of all simulation state.
const lattice = new Float32Array(64 ** 3)
let seed = 542971
for (let i = 0; i < lattice.length; i++) {
  seed = Math.imul(seed, 1664525) + 1013904223 >>> 0
  lattice[i] = seed / 4294967296
}
function noise(x: number, y: number, z: number, period: number) {
  const a = Math.floor(x), b = Math.floor(y), c = Math.floor(z)
  const u = smooth(x - a), v = smooth(y - b), w = smooth(z - c)
  const mask = period - 1
  const i = a & mask, j = (a + 1) & mask
  const k = (b & 63) * 4096, l = ((b + 1) & 63) * 4096
  const m = (c & mask) * 64, n = ((c + 1) & mask) * 64
  return mix(
    mix(mix(lattice[k + m + i], lattice[k + m + j], u), mix(lattice[k + n + i], lattice[k + n + j], u), w),
    mix(mix(lattice[l + m + i], lattice[l + m + j], u), mix(lattice[l + n + i], lattice[l + n + j], u), w), v)
}

function buildVolume(sunX: number, sunZ: number, sunLength: number) {
  const optical = new Float32Array(area)
  for (let layer = layers - 1; layer >= 0; layer--) {
    const h = (layer + 0.5) / layers
    const y = h * step * layers
    // Flat moist base, progressively smaller turrets towards the inversion.
    const threshold = 0.523 + 0.29 * h ** 2 + 0.22 * Math.exp(-h * 21)
    for (let i = 0; i < area; i++) {
      const x = ((i & 511) + y * sunX) / size
      const z = ((i >> 9) + y * sunZ) / size
      const cover = 0.39 * noise(x * 8, 5, z * 8, 8) + 0.22 * noise(x * 16, y / 48 + 13, z * 16, 16)
      if (cover + 0.39 < threshold) continue
      const puff = noise(x * 32, y / 16 + 21, z * 32, 32)
      const edge = noise(x * 64, y / 8 + 33, z * 64, 64)
      const fine = noise(x * 128, y / 4 + 47, z * 128, 64)
      const detail = 0.06 * fine + 0.035 * noise(x * 256, y / 2, z * 256, 64)
      const d = saturate((cover + 0.18 * puff + 0.115 * edge + detail - threshold) * 24)
      if (d === 0) continue
      const index = layer * area + i
      density[index] = Math.round(255 * d)
      const extinction = d * step * sunLength * extinctionRate
      const depth = optical[i] + extinction * 0.5
      // Broad diffuse skylight survives in the shadows of the upper lobes.
      light[index] = Math.round(255 * (0.43 * Math.exp(-depth) + 0.47 * Math.exp(-depth * 0.22) + 0.1 * h))
      optical[i] += extinction
    }
  }
}

function panorama(sunX: number, sunZ: number, sunLength: number) {
  const width = 2560, height = 768
  const pixels = new Uint8Array(width * height * 4)
  const elevation = [-15, 4, 12, 26, 44, 62, 90]
  const sky = [[232, 238, 234], [226, 236, 236], [191, 221, 232], [134, 191, 223],
    [90, 160, 208], [63, 134, 191], [52, 118, 178]]
  for (let row = 0; row < height; row++) {
    const degrees = (row + 0.5) / height * 105 - 15
    const pitch = degrees * Math.PI / 180
    const dy = Math.sin(pitch), radius = Math.cos(pitch)
    const stop = elevation.findIndex(e => e > degrees)
    const t = (degrees - elevation[stop - 1]) / (elevation[stop] - elevation[stop - 1])
    const [red, green, blue] = sky[stop].map((v, c) => mix(sky[stop - 1][c], v, t))
    const visibility = smooth(saturate((dy - 0.08) / 0.32))
    for (let col = 0; col < width; col++) {
      const angle = (col + 0.5) / width * 2 * Math.PI
      const dx = -Math.sin(angle) * radius, dz = Math.cos(angle) * radius
      const mu = Math.max(0, (dx * sunX + dy + dz * sunZ) / sunLength)
      const glow = mu ** 12 * 38 + mu ** 180 * 94 + mu ** 3100 * 165
      let transmittance = 1, illumination = 0
      // Front-to-back Beer–Lambert integration, with density-weighted light
      // so that empty neighbours cannot introduce dark fringes.
      if (visibility > 0) {
        const sx = (dx / dy - sunX) * step, sz = (dz / dy - sunZ) * step
        let x = 230 + base * dx / dy + 0.5 * sx, z = 250 + base * dz / dy + 0.5 * sz
        for (let k = 0; k < layers && transmittance > 0.004; k++, x += sx, z += sz) {
          const a = Math.floor(x), b = Math.floor(z)
          const u = x - a, v = z - b
          const i = a & 511, j = (a + 1) & 511
          const m = k * area + (b & 511) * size, n = k * area + ((b + 1) & 511) * size
          const d0 = density[m + i], d1 = density[m + j], d2 = density[n + i], d3 = density[n + j]
          if (!(d0 | d1 | d2 | d3)) continue
          const d = mix(mix(d0, d1, u), mix(d2, d3, u), v)
          if (d === 0) continue
          const l = mix(mix(d0 * light[m + i], d1 * light[m + j], u),
            mix(d2 * light[n + i], d3 * light[n + j], u), v)
          const weight = transmittance * (1 - Math.exp(-d * step * extinctionRate / (255 * dy)))
          illumination += weight * l / (255 * d)
          transmittance -= weight
        }
      }
      const alpha = (1 - transmittance) * visibility
      const lit = illumination * visibility * (1 + 0.48 * mu ** 8)
      const index = (row * width + col) * 4
      pixels[index] = Math.min(255, Math.round(mix(red + glow, 137, alpha) + lit * 158))
      pixels[index + 1] = Math.min(255, Math.round(mix(green + glow * 0.74, 159, alpha) + lit * 135))
      pixels[index + 2] = Math.min(255, Math.round(mix(blue + glow * 0.44, 185, alpha) + lit * 98))
      pixels[index + 3] = 255
    }
  }
  return { width, height, pixels }
}

self.onmessage = ({ data: [sunX, sunZ] }: MessageEvent<[number, number]>) => {
  const sunLength = Math.hypot(sunX, 1, sunZ)
  buildVolume(sunX, sunZ, sunLength)
  const result = panorama(sunX, sunZ, sunLength)
  self.postMessage(result, { transfer: [result.pixels.buffer] })
}
export {}
