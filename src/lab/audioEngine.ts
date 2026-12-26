import type { Run } from './audioPicture'
import { OCCLUDED_HZ } from './audioSpatial'
import type { Emitter, Placement } from './audioSpatial'
import { Fft } from './audioSpectrum'

export const RATE = 48_000
const TAP = 32_768
const FADE = 0.012

export async function loadClip(file: string, signal: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + 'media/' + file, { signal })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const bytes = await response.arrayBuffer()
  signal.throwIfAborted()
  // Decoding needs no user gesture, so the picture is ready before anything can play.
  return new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes)
}

interface Deck extends Run { node: AudioBufferSourceNode; fade: GainNode; duration: number; over: boolean }

interface Graph {
  ctx: AudioContext
  deckTap: AnalyserNode
  fader: GainNode
  effects: GainNode
  compressor: DynamicsCompressorNode
  meters: AnalyserNode[]
}

export const HOP = 512
export const PROBE = 2048

/** One demo shot and what the graph measured before and after the game's spatial rules. */
export interface Shot {
  at: Placement
  began: number
  duration: number
  done: boolean
  /** Dry level per hop. */
  envelope: number[]
  left: number
  right: number
  /** Summed power spectra over the whole shot. */
  dry: Float64Array
  ear: Float64Array
  dryEnergy: number
  earEnergy: number
}

interface Voice { shot: Shot; hop: number; node: AudioBufferSourceNode; gate: GainNode; nodes: AudioNode[]; taps: AnalyserNode[] }

/** Everything the Sound stage plays. It only opens an AudioContext when the player presses play. */
export class StageAudio {
  private graph?: Graph
  private deck?: Deck
  private voice?: Voice
  private rest = 0
  private ticket = 0
  private volume = 0
  private closed = false
  private readonly samples = new Float32Array(TAP)
  private readonly meter = new Float32Array(2048)
  private readonly taps = [0, 1, 2].map(() => new Float32Array(TAP))
  private readonly fft = new Fft(PROBE, RATE)

  constructor(private readonly effectsVolume: number, private readonly changed: () => void) {}

  get playing() { return Boolean(this.deck && !this.deck.over) }
  get context() { return this.graph?.ctx }

  position() {
    const { deck, graph } = this
    if (!deck || !graph) return this.rest
    const at = deck.offset + Math.max(0, graph.ctx.currentTime - deck.began)
    return deck.loop ? at % deck.duration : Math.min(at, deck.duration)
  }

  setVolume(volume: number) {
    this.volume = volume
    const { graph } = this
    if (!graph) return
    const now = graph.ctx.currentTime
    graph.fader.gain.setTargetAtTime(volume, now, 0.015)
    graph.effects.gain.setTargetAtTime(volume * this.effectsVolume, now, 0.015)
  }

  /** Call from a click or key press. False means a newer request replaced this one. */
  private async unlock() {
    const ticket = ++this.ticket
    if (this.closed) return false
    const { ctx } = this.graph ??= this.build()
    if (ctx.state !== 'running') {
      await Promise.race([ctx.resume(), new Promise((_, reject) => setTimeout(reject, 3000, new Error('Audio did not start')))])
    }
    return ticket === this.ticket && ctx.state === 'running'
  }

  private build(): Graph {
    const ctx = new AudioContext({ sampleRate: RATE })
    const analyser = (size: number) => {
      const node = ctx.createAnalyser()
      node.fftSize = size
      return node
    }
    const output = ctx.createGain()
    const splitter = ctx.createChannelSplitter(2)
    const meters = [analyser(2048), analyser(2048)]
    const fader = ctx.createGain()
    const effects = ctx.createGain()
    const compressor = ctx.createDynamicsCompressor()
    fader.gain.value = this.volume
    effects.gain.value = this.volume * this.effectsVolume
    // Same settings as the match effects bus.
    compressor.threshold.value = -12
    compressor.ratio.value = 5
    fader.connect(output)
    effects.connect(compressor).connect(output)
    output.connect(ctx.destination)
    output.connect(splitter)
    meters.forEach((meter, channel) => splitter.connect(meter, channel))
    // The system can stop audio too, for example when the device goes away.
    ctx.onstatechange = () => {
      if (ctx.state === 'running' || !(this.playing || this.voice)) return
      this.pause()
      this.stopShot()
      this.changed()
    }
    return { ctx, deckTap: analyser(TAP), fader, effects, compressor, meters }
  }

  async play(buffer: AudioBuffer, loop: boolean, at = this.position()) {
    if (!await this.unlock()) return
    this.stopShot()
    this.start(buffer, loop, at)
    this.changed()
  }

  private start(buffer: AudioBuffer, loop: boolean, at: number) {
    const { ctx, deckTap, fader } = this.graph!
    this.silenceDeck()
    const offset = at >= buffer.duration - 0.005 ? 0 : Math.max(0, at)
    const node = ctx.createBufferSource()
    const fade = ctx.createGain()
    node.buffer = buffer
    node.loop = loop
    // The tap sits before the volume control. Muting changes what you hear, not the measurement.
    node.connect(deckTap)
    node.connect(fade).connect(fader)
    const began = ctx.currentTime + 0.01
    if (offset > 0) {
      fade.gain.setValueAtTime(0, began)
      fade.gain.linearRampToValueAtTime(1, began + FADE)
    }
    const deck: Deck = { node, fade, began, offset, loop, next: 0, over: false, duration: buffer.duration }
    node.start(began, offset)
    node.onended = () => {
      node.disconnect()
      fade.disconnect()
      if (this.deck !== deck) return
      deck.over = true
      this.changed()
    }
    this.deck = deck
  }

  seek(buffer: AudioBuffer, loop: boolean, at: number) {
    if (this.playing) this.start(buffer, loop, at)
    else {
      this.silenceDeck()
      this.rest = at
    }
  }

  private silenceDeck() {
    const { deck, graph } = this
    this.deck = undefined
    if (!deck || deck.over || !graph) return
    const now = graph.ctx.currentTime
    deck.node.disconnect(graph.deckTap)
    deck.fade.gain.cancelScheduledValues(now)
    deck.fade.gain.setTargetAtTime(0, now, FADE / 3)
    deck.node.stop(now + FADE * 2)
  }

  pause() {
    this.ticket++
    this.rest = this.position()
    this.silenceDeck()
  }

  /** Forgets the current clip and position. */
  clear() {
    this.pause()
    this.rest = 0
  }

  /** Copies the latest deck output. Undefined while there is nothing to measure. */
  tap() {
    const { deck, graph } = this
    if (!deck || !graph) return
    graph.deckTap.getFloatTimeDomainData(this.samples)
    return { samples: this.samples, now: graph.ctx.currentTime, run: deck as Run }
  }

  /** Output peak per channel after volume, linear. */
  levels(): [number, number] {
    const peaks = this.graph?.meters.map((meter) => {
      meter.getFloatTimeDomainData(this.meter)
      let peak = 0
      for (const sample of this.meter) peak = Math.max(peak, Math.abs(sample))
      return peak
    })
    return [peaks?.[0] ?? 0, peaks?.[1] ?? 0]
  }

  async fire(buffer: AudioBuffer, emitter: Emitter, at: Placement): Promise<Shot | undefined> {
    if (this.playing) this.pause()
    if (!await this.unlock()) return
    this.stopShot()
    const { ctx, effects } = this.graph!
    const node = ctx.createBufferSource()
    const dry = ctx.createGain()
    const gate = ctx.createGain()
    const panner = ctx.createStereoPanner()
    const splitter = ctx.createChannelSplitter(2)
    const taps = [0, 1, 2].map(() => {
      const tap = ctx.createAnalyser()
      tap.fftSize = TAP
      return tap
    })
    node.buffer = buffer
    node.playbackRate.value = emitter.rate
    dry.gain.value = emitter.gain
    gate.gain.value = at.gain
    panner.pan.value = at.pan
    node.connect(dry).connect(gate)
    dry.connect(taps[0])
    const nodes: AudioNode[] = [dry, gate, panner, splitter, ...taps]
    if (at.clear) gate.connect(panner)
    else {
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = OCCLUDED_HZ
      gate.connect(filter).connect(panner)
      nodes.push(filter)
    }
    panner.connect(effects)
    panner.connect(splitter)
    splitter.connect(taps[1], 0)
    splitter.connect(taps[2], 1)
    const began = ctx.currentTime + 0.02
    node.start(began)
    const shot: Shot = { at, began, duration: buffer.duration / emitter.rate, done: false, envelope: [], left: 0, right: 0,
      dry: new Float64Array(PROBE / 2), ear: new Float64Array(PROBE / 2), dryEnergy: 0, earEnergy: 0 }
    this.voice = { shot, hop: 0, node, gate, nodes, taps }
    this.changed()
    return shot
  }

  /** Feeds newly played samples into the current shot. */
  measure() {
    const { voice, graph } = this
    if (!voice || !graph) return
    const { shot, taps } = voice
    taps.forEach((tap, i) => tap.getFloatTimeDomainData(this.taps[i]))
    const now = graph.ctx.currentTime
    const [dry, left, right] = this.taps
    for (;; voice.hop++) {
      const end = shot.began + (voice.hop + 1) * HOP / RATE
      if (end > now) break
      const stop = TAP - Math.round((now - end) * RATE)
      if (stop < PROBE) continue
      let level = 0, l = 0, r = 0
      for (let i = stop - HOP; i < stop; i++) {
        level += dry[i] * dry[i]
        l += left[i] * left[i]
        r += right[i] * right[i]
      }
      shot.envelope[voice.hop] = Math.sqrt(level / HOP)
      shot.left = Math.sqrt(l / HOP)
      shot.right = Math.sqrt(r / HOP)
      shot.dryEnergy += level
      shot.earEnergy += l + r
      const add = (samples: Float32Array, into: Float64Array) => {
        const power = this.fft.run(samples, stop - PROBE)
        for (let i = 0; i < into.length; i++) into[i] += power[i]
      }
      add(dry, shot.dry)
      add(left, shot.ear)
      add(right, shot.ear)
    }
    if (now > shot.began + shot.duration + PROBE / RATE) {
      this.stopShot()
      shot.done = true
      this.changed()
    }
  }

  stopShot() {
    const { voice, graph } = this
    this.voice = undefined
    if (!voice || !graph) return
    const now = graph.ctx.currentTime
    voice.gate.gain.setTargetAtTime(0, now, FADE / 3)
    voice.node.onended = () => {
      voice.node.disconnect()
      for (const node of voice.nodes) node.disconnect()
    }
    // A source that already ended never fires again, so release it here.
    if (now > voice.shot.began + voice.shot.duration) voice.node.onended(new Event('ended'))
    else voice.node.stop(now + FADE * 2)
  }

  /** Stops all sound and lets the audio device sleep. */
  halt() {
    this.pause()
    this.stopShot()
    void this.graph?.ctx.suspend().catch(() => {})
  }

  dispose() {
    this.closed = true
    this.ticket++
    this.deck?.node.disconnect()
    this.voice?.node.disconnect()
    this.deck = undefined
    this.voice = undefined
    const ctx = this.graph?.ctx
    this.graph = undefined
    if (!ctx) return
    ctx.onstatechange = null
    void ctx.close().catch(() => {})
  }
}
