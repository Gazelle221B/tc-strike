/** One STFT for both the decoded file and the live output, so their levels compare directly. */
export const MIN_HZ = 40
export const MAX_HZ = 20_000
export const FLOOR_DB = -100
export const CEIL_DB = -8
export const ROWS = 288

const octaves = Math.log2(MAX_HZ / MIN_HZ)
/** 0 is the bottom of the axis, 1 the top. */
export const freqToUnit = (hz: number) => Math.log2(hz / MIN_HZ) / octaves
export const unitToFreq = (unit: number) => MIN_HZ * 2 ** (unit * octaves)
export const toDb = (power: number) => 10 * Math.log10(Math.max(power, 1e-12))
export const encodeDb = (db: number) =>
  Math.max(0, Math.min(255, Math.round((db - FLOOR_DB) / (CEIL_DB - FLOOR_DB) * 255)))
export const decodeDb = (level: number) => FLOOR_DB + level / 255 * (CEIL_DB - FLOOR_DB)

/** Hann-windowed radix-2 FFT. A full-scale sine reads 0 dBFS at its bin. */
export class Fft {
  readonly power: Float32Array
  private readonly re: Float32Array
  private readonly im: Float32Array
  private readonly window: Float32Array
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private readonly order: Uint16Array

  constructor(readonly size: number, readonly rate: number) {
    this.power = new Float32Array(size / 2)
    this.re = new Float32Array(size)
    this.im = new Float32Array(size)
    this.window = Float32Array.from({ length: size }, (_, i) => (1 - Math.cos(2 * Math.PI * i / size)) * 2 / size)
    this.cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos(2 * Math.PI * i / size))
    this.sin = Float32Array.from({ length: size / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / size))
    this.order = new Uint16Array(size)
    for (let i = 1; i < size; i++) this.order[i] = this.order[i >> 1] >> 1 | (i & 1 ? size >> 1 : 0)
  }

  /** Reads `size` samples from `start`. Anything outside the array is silence. */
  run(samples: Float32Array, start: number) {
    const { size, re, im, cos, sin, order, power } = this
    for (let i = 0; i < size; i++) re[order[i]] = (samples[start + i] ?? 0) * this.window[i]
    im.fill(0)
    for (let half = 1; half < size; half *= 2) {
      const stride = size / half / 2
      for (let block = 0; block < size; block += half * 2) {
        for (let k = 0; k < half; k++) {
          const a = block + k
          const b = a + half
          const c = cos[k * stride]
          const s = sin[k * stride]
          const x = re[b] * c - im[b] * s
          const y = re[b] * s + im[b] * c
          re[b] = re[a] - x
          im[b] = im[a] - y
          re[a] += x
          im[a] += y
        }
      }
    }
    for (let i = 0; i < size / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i]
    return power
  }
}

/** Spreads FFT bins over log-spaced rows, top row first. Wide rows keep their loudest bin. */
export class LogRows {
  private readonly low: Float32Array
  private readonly high: Float32Array

  constructor(readonly count: number, size: number, rate: number) {
    const bin = (unit: number) => Math.min(size / 2 - 1, unitToFreq(unit) * size / rate)
    this.low = Float32Array.from({ length: count }, (_, row) => bin(1 - (row + 1) / count))
    this.high = Float32Array.from({ length: count }, (_, row) => bin(1 - row / count))
  }

  peak(power: ArrayLike<number>, row: number) {
    const low = this.low[row]
    const high = this.high[row]
    const first = Math.ceil(low)
    const last = Math.floor(high)
    if (last - first < 1) {
      const middle = (low + high) / 2
      const base = Math.floor(middle)
      const next = Math.min(base + 1, power.length - 1)
      return power[base] + (power[next] - power[base]) * (middle - base)
    }
    let peak = 0
    for (let bin = first; bin <= last; bin++) peak = Math.max(peak, power[bin])
    return peak
  }

  write(power: ArrayLike<number>, out: Uint8Array, offset = 0) {
    for (let row = 0; row < this.count; row++) out[offset + row] = encodeDb(toDb(this.peak(power, row)))
  }
}

/** Columns per second and window for a clip. Short sounds need timing, music needs pitch. */
export function resolution(duration: number) {
  return { cps: Math.max(60, Math.min(1000, 1400 / duration)), size: duration < 3 ? 1024 : 4096 }
}

export interface Peak { hz: number; db: number }

export function loudest(rows: ArrayLike<number>): Peak | undefined {
  let best = 0
  for (let row = 1; row < rows.length; row++) if (rows[row] > rows[best]) best = row
  if (!rows[best]) return
  return { hz: unitToFreq(1 - (best + 0.5) / rows.length), db: decodeDb(rows[best]) }
}

type Stop = [at: number, r: number, g: number, b: number]
/** Lightness rises with level in both ramps. */
const ramps = {
  live: [[0, 10, 19, 29], [0.28, 14, 45, 62], [0.52, 22, 116, 121], [0.76, 86, 242, 210], [1, 255, 252, 240]],
  file: [[0, 10, 19, 29], [0.35, 17, 33, 47], [0.7, 46, 71, 90], [1, 112, 139, 158]],
} satisfies Record<string, Stop[]>

export function palette(name: keyof typeof ramps) {
  const stops: Stop[] = ramps[name]
  const out = new Uint32Array(256)
  const bytes = new Uint8Array(out.buffer)
  for (let i = 0; i < 256; i++) {
    const at = i / 255
    const next = Math.max(1, stops.findIndex(stop => stop[0] >= at))
    const a = stops[next - 1]
    const b = stops[next]
    const mix = (at - a[0]) / (b[0] - a[0])
    for (let c = 0; c < 3; c++) bytes[i * 4 + c] = Math.round(a[c + 1] + (b[c + 1] - a[c + 1]) * mix)
    bytes[i * 4 + 3] = 255
  }
  return out
}
