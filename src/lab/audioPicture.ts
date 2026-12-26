import { Fft, LogRows, palette, resolution, ROWS } from './audioSpectrum'

const ramps = { file: palette('file'), live: palette('live') }

interface Layer { data: Uint8Array; canvas: HTMLCanvasElement; pen: CanvasRenderingContext2D }

/** Where a run of playback began: AudioContext time and position in the clip. */
export interface Run { began: number; offset: number; loop: boolean; next: number }

/**
 * Two spectrograms of one clip on the same grid. `file` comes from the decoded samples and shows
 * what is ahead. `live` holds only columns measured from the running audio graph.
 */
export class Picture {
  readonly cps: number
  readonly columns: number
  readonly rate: number
  readonly duration: number
  readonly file: Layer
  readonly live: Layer
  readonly heard: Uint8Array
  heardCount = 0
  drafted = 0
  private readonly mono: Float32Array
  private readonly fft: Fft
  private readonly rows: LogRows
  private readonly strip: ImageData
  private readonly pixels: Uint32Array
  readonly now = new Uint8Array(ROWS)

  constructor(buffer: AudioBuffer) {
    const { cps, size } = resolution(buffer.duration)
    this.cps = cps
    this.rate = buffer.sampleRate
    this.duration = buffer.duration
    this.columns = Math.ceil(buffer.duration * cps)
    this.heard = new Uint8Array(this.columns)
    this.fft = new Fft(size, this.rate)
    this.rows = new LogRows(ROWS, size, this.rate)
    // AnalyserNode down-mixes the same way, so both layers see one signal.
    this.mono = buffer.getChannelData(0).slice()
    if (buffer.numberOfChannels > 1) {
      const right = buffer.getChannelData(1)
      for (let i = 0; i < right.length; i++) this.mono[i] = (this.mono[i] + right[i]) / 2
    }
    this.file = this.layer()
    this.live = this.layer()
    this.strip = new ImageData(1, ROWS)
    this.pixels = new Uint32Array(this.strip.data.buffer)
  }

  private layer(): Layer {
    const canvas = document.createElement('canvas')
    canvas.width = this.columns
    canvas.height = ROWS
    return { data: new Uint8Array(this.columns * ROWS), canvas, pen: canvas.getContext('2d')! }
  }

  private put(name: 'file' | 'live', column: number, power: Float32Array) {
    const layer = this[name]
    const at = column * ROWS
    this.rows.write(power, layer.data, at)
    for (let row = 0; row < ROWS; row++) this.pixels[row] = ramps[name][layer.data[at + row]]
    layer.pen.putImageData(this.strip, column, 0)
  }

  /** Analyses more of the file for up to `budget` ms. Returns false once it is finished. */
  draft(budget: number) {
    const until = performance.now() + budget
    while (this.drafted < this.columns && performance.now() < until) {
      const start = Math.round(this.drafted / this.cps * this.rate) - this.fft.size / 2
      this.put('file', this.drafted++, this.fft.run(this.mono, start))
    }
    return this.drafted < this.columns
  }

  /** Measures every column whose window has fully played. `samples` is the output up to `now`. */
  listen(samples: Float32Array, now: number, run: Run) {
    const half = this.fft.size / 2 / this.rate
    for (;; run.next++) {
      if (!run.loop && run.next >= this.columns) return
      const centre = run.began + run.next / this.cps - run.offset
      if (centre + half > now) return
      // After a seek the first windows would still contain the previous position.
      if (run.offset > 0 && centre - half < run.began) continue
      const start = samples.length - Math.round((now - centre + half) * this.rate)
      if (start < 0) continue
      const column = run.next % this.columns
      this.put('live', column, this.fft.run(samples, start))
      if (!this.heard[column]) {
        this.heard[column] = 1
        this.heardCount++
      }
    }
  }

  /** Spectrum of the most recent window, for the meter. */
  snapshot(samples: Float32Array) {
    this.rows.write(this.fft.run(samples, samples.length - this.fft.size), this.now)
  }
}
