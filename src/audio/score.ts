import type { Settings } from '../game/settings'
import { decodeMedia } from './radio'

export type Track = 'undertow' | 'breakwater'

/** One soundtrack bus, separate from combat. A real user gesture unlocks playback. */
export class Score {
  private ctx?: AudioContext
  private output?: GainNode
  private analyser?: AnalyserNode
  private bins = new Uint8Array(256)
  private current?: Track
  private source?: AudioBufferSourceNode
  private clips = new Map<string, Promise<AudioBuffer>>()
  private change = 0
  private shown = true
  private wanted?: Track
  private muted = false
  constructor(private readonly settings: Settings) {}

  activate() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext()
        this.output = this.ctx.createGain()
        this.output.gain.value = 0
        this.analyser = this.ctx.createAnalyser()
        this.analyser.fftSize = 512
        this.analyser.smoothingTimeConstant = 0.61
        this.output.connect(this.analyser).connect(this.ctx.destination)
        this.refresh()
      } catch { return }
    }
    void this.ctx.resume().catch(() => {})
  }

  private load(name: string) {
    let buffer = this.clips.get(name)
    if (!buffer) {
      buffer = decodeMedia(this.ctx!, name)
      this.clips.set(name, buffer)
      void buffer.catch(() => this.clips.delete(name))
    }
    return buffer
  }

  select(track?: Track, mute = false) {
    this.wanted = track
    this.muted = mute
    this.refresh()
  }

  setVisible(visible: boolean) {
    this.shown = visible
    this.refresh()
  }

  private refresh() {
    const ctx = this.ctx
    if (!ctx || !this.output) return
    const volume = this.settings.volume * this.settings.musicVolume
    const track = this.shown && !this.muted && volume ? this.wanted : undefined
    const gain = this.output.gain
    const now = ctx.currentTime
    if (track === this.current) {
      if (track) gain.setTargetAtTime(volume * 0.64, now, 0.05)
      return
    }
    this.current = track
    const revision = ++this.change
    gain.cancelScheduledValues(now)
    gain.setTargetAtTime(0, now, 0.025)
    if (this.source) {
      const old = this.source
      old.stop(now + 0.12)
      old.onended = () => old.disconnect()
      this.source = undefined
    }
    if (!track) return
    void this.load(track + '.mp3').then(buffer => {
      if (this.change !== revision || ctx.state === 'closed') return
      const start = Math.max(now + 0.12, ctx.currentTime)
      const voice = ctx.createBufferSource()
      voice.buffer = buffer
      voice.loop = true
      voice.connect(this.output!)
      voice.start(start)
      this.source = voice
      gain.setTargetAtTime(this.settings.volume * this.settings.musicVolume * 0.64, start, 0.1)
    }).catch(() => { if (this.change === revision) this.current = undefined })
  }

  click() {
    const ctx = this.ctx
    if (!ctx || !this.shown || this.muted || ctx.state !== 'running') return
    const now = ctx.currentTime
    void this.load('latch.wav').then(buffer => {
      if (ctx.state !== 'running' || ctx.currentTime - now > 0.18 || this.muted) return
      const node = ctx.createBufferSource()
      const gain = ctx.createGain()
      gain.gain.value = this.settings.volume * this.settings.effectsVolume * 0.14
      node.buffer = buffer
      node.connect(gain).connect(ctx.destination)
      node.onended = () => { node.disconnect(); gain.disconnect() }
      node.start()
    }).catch(() => {})
  }

  spectrum() {
    this.analyser?.getByteFrequencyData(this.bins)
    return this.bins
  }

  dispose() {
    ++this.change
    this.source?.stop()
    this.output?.disconnect()
    this.analyser?.disconnect()
    void this.ctx?.close().catch(() => {})
  }
}
