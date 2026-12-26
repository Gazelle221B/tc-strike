import { gunfire, reloadLatch, wall } from './cues'
import { broadcastCue } from './commentary'
import type { Eliminations } from '../game/highlights'
import { Radio, decodeMedia } from './radio'
import { layout, shutterState } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import type { Settings } from '../game/settings'
import { operation, tickAge } from '../game/operations'
import { mapData, params } from '../game/sim'

type Bus = 'critical' | 'world' | 'self' | 'ui'
type Sound = 'blade' | 'shot' | 'head' | 'hit' | 'kill' | 'damage' | 'step' | 'reload' |
  'beep' | 'blast' | 'plant' | 'defuse' | 'interact' | 'start' | 'win' | 'loss' | 'impact' | 'ui' | 'pulse' | 'smoke' | 'trap' | 'ping' | 'crack' | 'breach'

interface Request {
  sound: Sound
  priority: 0 | 1 | 2 | 3
  bus: Bus
  weapon?: number
  chain?: number
  spatial?: { pan: number; level: number; occluded: boolean }
}

interface Voice {
  priority: Request['priority']
  gate: GainNode
  nodes: AudioScheduledSourceNode[]
  chain: AudioNode[]
  end: number
}

const { eventKind: kind, playerFlags: flags } = layout
const duckGain = 10 ** (-6 / 20)

export class Sfx {
  private context?: AudioContext
  private radio?: Radio
  private roar: Partial<Record<'tag' | 'crystal' | 'surge' | 'victory', AudioBuffer>> = {}
  private report?: AudioBuffer
  private breach?: AudioBuffer
  private lastScene?: GameView['header']
  private latch?: AudioBuffer
  private master?: GainNode
  private compressor?: DynamicsCompressorNode
  private noise?: AudioBuffer
  private buses?: Record<Bus, GainNode>
  private readonly voices = new Set<Voice>()
  private readonly pending: Request[] = []
  private readonly recent = new Map<string, number>()
  private step = 0

  constructor(private readonly settings: Settings, private readonly los: (from: Vec3, to: Vec3) => boolean,
    private readonly radioEnabled: boolean | 'caster' = true) {}

  async resume() {
    try {
      if (!this.context) {
        const context = new AudioContext()
        this.context = context
        this.compressor = context.createDynamicsCompressor()
        this.compressor.threshold.value = -12
        this.compressor.ratio.value = 5
        this.compressor.connect(context.destination)
        if (this.radioEnabled) this.radio = new Radio(context, this.compressor, this.settings, this.radioEnabled === 'caster')
        for (const name of ['tag', 'crystal', 'surge', 'victory'] as const) {
          void decodeMedia(context, name + '.wav').then(clip => { this.roar[name] = clip }).catch(() => {})
        }
        void decodeMedia(context, 'breach.wav').then(b => { this.breach = b }).catch(() => {})
        void decodeMedia(context, 'report.wav').then(b => { this.report = b }).catch(() => {})
        void decodeMedia(context, 'latch.wav').then(b => { this.latch = b }).catch(() => {})
        const master = context.createGain()
        this.master = master
        master.gain.value = this.settings.volume * this.settings.effectsVolume
        master.connect(this.compressor)
        const bus = () => {
          const node = context.createGain()
          node.connect(master)
          return node
        }
        this.buses = { critical: bus(), world: bus(), self: bus(), ui: bus() }
        const length = 2 * context.sampleRate
        this.noise = context.createBuffer(1, length, context.sampleRate)
        const samples = this.noise.getChannelData(0)
        for (let i = 0; i < length; i++) samples[i] = Math.random() * 2 - 1
      }
      this.radio?.preload()
      await this.context.resume()
    } catch {
      // The dialog can be reopened to retry resuming on the next gesture.
    }
  }

  async ui() {
    // The lobby has no live audio frame. Play from the purchase gesture, never on the next spawn.
    if (this.context?.state !== 'running') await this.resume()
    if (!this.master || this.context?.state !== 'running') return
    const now = this.context.currentTime
    if (now - (this.recent.get('ui') ?? -Infinity) < .03 || !this.makeSpace(3, now)) return
    this.recent.set('ui', now)
    this.master.gain.value = this.settings.volume * this.settings.effectsVolume
    this.play({ sound: 'ui', priority: 3, bus: 'ui' }, now)
  }

  frame(view: GameView, events: GameEvent[], ear: Vec3, yaw: number, chain = 1,
    broadcast?: { kills: Eliminations; speed: number }) {
    const context = this.context
    if (!context || context.state !== 'running' || !this.master) {
      this.pending.length = 0
      this.lastScene = undefined
      return
    }
    const now = context.currentTime
    this.radio?.frame(view, broadcast && broadcast.speed <= 1
      ? broadcastCue(view, this.lastScene, events, broadcast.kills) : undefined)
    this.master.gain.setTargetAtTime(this.settings.volume * this.settings.effectsVolume, now, 0.03)
    const local = view.header.localSlot
    const listener = view.view.spectateSlot === layout.none ? local : view.view.spectateSlot
    const isDef = Boolean((view.players.find((p) => p.slot === local)?.flags ?? 0) & flags.def)
    const critical = (sound: Sound) => this.pending.push({ sound, priority: 0, bus: 'critical' })
    const place = (sound: Sound, at: Vec3, radius: number, priority: Request['priority'], listenerOwned = false, weapon?: number) => {
      const dx = at[0] - ear[0]
      const dz = at[2] - ear[2]
      const distance = Math.hypot(dx, dz)
      if (!listenerOwned && distance > radius) return
      this.pending.push({
        sound, weapon, priority, bus: listenerOwned ? 'self' : 'world',
        spatial: listenerOwned ? undefined : {
          pan: Math.max(-1, Math.min(1, (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.max(0.1, distance))),
          level: 1 / (1 + distance * (radius === Infinity ? 0.09 : 2 / radius)),
          occluded: !this.los(ear, at),
        },
      })
    }
    // Only audible state transitions count. A late snapshot or a seek can show already-open gates.
    const h = view.header
    const prev = this.lastScene
    this.lastScene = h
    if (prev && h.flags !== prev.flags && h.roundNo === prev.roundNo && h.epoch === prev.epoch &&
        h.tick > prev.tick && h.tick - prev.tick < params.tickRate && h.phase !== layout.phase.buy) {
      mapData.shutters?.forEach(({ min, max }, index) => {
        const damage = shutterState(h.flags, index)
        if (damage <= shutterState(prev.flags, index)) return
        const face = ear[2] > (min[2] + max[2]) / 2 ? max[2] + .06 : min[2] - .06
        const point: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, face]
        place(damage === 2 ? 'breach' : 'crack', point, damage === 2 ? 26 : 16, 1)
      })
    }
    for (const [index, event] of events.entries()) {
      // Restoring a late joiner's field state must not replay historical sounds.
      if (operation(event.kind) && tickAge(view.header.tick, event.tickLo) > 20) continue
      const owner = view.players.find((p) => p.slot === event.slotA)
      const self = listener === event.slotA
      const enemy = owner && Boolean(owner.flags & flags.def) !== isDef
      const source = event.source ?? event.position
      const position: Vec3 = event.kind === kind.shot || event.kind === kind.reloadStart
        ? [source[0], source[1] + 1.25, source[2]] : [source[0], source[1] + 0.15, source[2]]
      const spatial = (sound: Sound, radius: number, priority?: Request['priority'], weapon?: number,
        at = position, listenerOwned = self) => {
        place(sound, at, radius, priority ?? (self ? 2 : enemy ? 1 : 3), listenerOwned, weapon)
      }
      switch (event.kind) {
        case kind.shot: {
          const range = params.weapons[event.arg]?.noiseRadius ?? 0
          if (event.arg === 0) spatial('blade', 2)
          else if (range > 0) spatial('shot', range, undefined, event.arg)
          const next = events[index + 1]
          if (event.arg !== 0 && !(next?.slotA === event.slotA && next.tickLo === event.tickLo &&
              (next.kind === kind.hitBody || next.kind === kind.hitHead))) {
            const [x, y, z] = event.position
            spatial('impact', 14, 3, undefined, [x, y + 0.05, z], false)
          }
          break
        }
        case kind.scan: spatial('pulse', 15, 1); break
        case kind.veil: spatial('smoke', 12, 1); break
        case kind.anchor: spatial('trap', 6, 2); break
        case kind.disarm: spatial('impact', 10, 2); break
        case kind.reveal:
          if (!enemy || event.slotB === local) this.pending.push({ sound: 'ping', priority: 1, bus: 'ui' })
          break
        case kind.footstep: spatial('step', params.noise.footstepRadius); break
        case kind.land: spatial('step', params.noise.landRadius); break
        case kind.reloadStart: spatial('reload', params.noise.reloadRadius, self ? 2 : 3, event.arg); break
        case kind.plantStart: spatial('interact', params.noise.interactRadius, self ? 2 : enemy ? 1 : 3); break
        case kind.defuseStart: spatial('interact', params.noise.interactRadius, 1); break
        case kind.bombBeep: spatial('beep', Infinity, 1); break
        case kind.hitBody:
        case kind.hitHead:
          if (event.slotB === local) critical('damage')
          if (event.slotA === local) critical(event.kind === kind.hitHead ? 'head' : 'hit')
          break
        case kind.kill:
          if (event.slotA === local && event.slotB !== local)
            this.pending.push({ sound: 'kill', priority: 0, bus: 'critical', chain })
          break
        case kind.planted: critical('plant'); break
        case kind.defused: critical('defuse'); break
        case kind.exploded: critical('blast'); break
        case kind.phaseChange: if (event.arg === layout.phase.live) critical('start'); break
        case kind.roundEnd: {
          const won = !!broadcast || view.header.winner === (isDef ? layout.winner.def : layout.winner.atk)
          const final = Math.max(view.header.scoreAtk, view.header.scoreDef) >= params.round.winsRequired
          this.pending.push({ sound: won ? 'win' : 'loss', priority: 0, bus: 'critical', chain: final ? 2 : 1 })
          break
        }
        case kind.dryFire: if (self) spatial('impact', 1, 2); break
      }
    }

    this.pending.sort((a, b) => a.priority - b.priority)
    let started = 0
    let kept = 0
    for (const request of this.pending) {
      const key = request.sound === 'shot' ? 'shot' + request.weapon : request.sound
      if (now - (this.recent.get(key) ?? -Infinity) < 0.03) continue
      if (started === 4 || !this.makeSpace(request.priority, now)) {
        if (request.priority === 0) this.pending[kept++] = request
        continue
      }
      this.recent.set(key, now)
      this.play(request, now)
      started++
    }
    this.pending.length = kept
  }

  private makeSpace(priority: Request['priority'], now: number) {
    for (const voice of this.voices) if (voice.end <= now) this.release(voice)
    if (this.voices.size < 16) return true
    const victim = [...this.voices].filter((voice) => voice.priority > priority)
      .sort((a, b) => b.priority - a.priority || a.end - b.end)[0]
    if (victim) this.release(victim)
    return Boolean(victim)
  }

  private release(voice: Voice) {
    for (const source of voice.nodes) {
      source.stop()
      source.disconnect()
    }
    for (const node of voice.chain) node.disconnect()
    voice.gate.disconnect()
    this.voices.delete(voice)
  }

  private play(request: Request, now: number) {
    const context = this.context!
    const buses = this.buses!
    const gate = context.createGain()
    const voice: Voice = { gate, priority: request.priority, nodes: [], chain: [], end: now }
    let output: AudioNode = gate
    if (request.spatial) {
      const { pan, occluded, level } = request.spatial
      gate.gain.value = level * (occluded ? wall.gain : 1)
      if (occluded) {
        const filter = context.createBiquadFilter()
        filter.type = 'lowpass'
        filter.frequency.value = wall.hz
        output.connect(filter)
        output = filter
        voice.chain.push(filter)
      }
      const panner = context.createStereoPanner()
      panner.pan.value = pan
      output.connect(panner)
      output = panner
      voice.chain.push(panner)
    }
    output.connect(buses[request.bus])
    if (request.priority === 0) {
      const hitConfirm = request.sound === 'hit' || request.sound === 'head'
      for (const bus of hitConfirm ? [buses.world] : [buses.world, buses.self]) {
        bus.gain.cancelScheduledValues(now)
        bus.gain.setValueAtTime(duckGain, now)
        bus.gain.setValueAtTime(duckGain, now + 0.15)
        bus.gain.linearRampToValueAtTime(1, now + 0.175)
      }
    }
    const envelope = (source: AudioScheduledSourceNode, start: number, duration: number, level: number,
      filter?: BiquadFilterNode) => {
      const gain = context.createGain()
      const at = now + start
      const end = at + duration
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(level, at + 0.003)
      gain.gain.exponentialRampToValueAtTime(0.0001, end)
      if (filter) {
        source.connect(filter)
        filter.connect(gain)
        voice.chain.push(filter)
      } else source.connect(gain)
      gain.connect(gate)
      source.start(at)
      source.stop(end)
      voice.nodes.push(source)
      voice.chain.push(gain)
      voice.end = Math.max(voice.end, end)
    }
    const tone = (from: number, duration: number, level: number, to = from, start = 0, type: OscillatorType = 'sine') => {
      const oscillator = context.createOscillator()
      oscillator.type = type
      oscillator.frequency.setValueAtTime(from, now + start)
      oscillator.frequency.exponentialRampToValueAtTime(to, now + start + duration)
      envelope(oscillator, start, duration, level)
    }
    const noise = (frequency: number, duration: number, level: number, type: BiquadFilterType = 'bandpass',
      start = 0, end = frequency) => {
      const source = context.createBufferSource()
      source.buffer = this.noise!
      const filter = context.createBiquadFilter()
      filter.type = type
      filter.frequency.setValueAtTime(frequency, now + start)
      filter.frequency.exponentialRampToValueAtTime(end, now + start + duration)
      envelope(source, start, duration, level, filter)
    }
    const sample = (buffer: AudioBuffer | undefined, rate: number, level: number, delay = 0) => {
      if (!buffer) return
      const node = context.createBufferSource()
      node.buffer = buffer
      node.playbackRate.value = rate
      const gain = context.createGain()
      gain.gain.value = level
      node.connect(gain).connect(gate)
      node.start(now + delay)
      voice.nodes.push(node)
      voice.chain.push(gain)
      voice.end = Math.max(voice.end, now + delay + buffer.duration / rate)
    }
    switch (request.sound) {
      case 'shot': {
        const gun = gunfire[request.weapon ?? 1] ?? gunfire[1]
        sample(this.report, gun.rate, gun.weight)
        noise(gun.band, gun.time, gun.weight * (this.report ? 0.62 : 1))
        tone(180, gun.time, gun.weight * 0.75, 60)
        if (request.weapon === 4) noise(460, 0.6, 0.18, 'lowpass', 0.1)
        break
      }
      case 'blade': noise(1600, 0.065, 0.12); break
      case 'head':
        sample(this.roar.crystal, 1.05, 0.32)
        tone(1800, 0.09, 0.14)
        tone(2700, 0.09, 0.13)
        noise(4400, 0.018, 0.22)
        break
      case 'hit': sample(this.roar.tag, 1.08, 0.44); tone(400, 0.05, 0.21, 240); break
      case 'damage': noise(650, 0.14, 0.31, 'lowpass'); tone(116, 0.10, 0.20, 58); break
      case 'kill': {
        // One low-frequency transient and an ascending metallic overtone per confirmed elimination.
        const rank = Math.max(0, Math.min(2, (request.chain ?? 1) - 1))
        const pitch = [620, 814, 1060][rank]
        sample(this.roar.surge, 1.21 + rank * 0.07, 0.35 + rank * 0.055)
        tone(pitch * 0.78, 0.16, 0.18, pitch, 0.015, 'triangle')
        tone(pitch * 1.93, 0.26, 0.1, pitch * 2, 0.055)
        if (rank > 0) sample(this.roar.crystal, 0.74 + rank * 0.14, 0.18, 0.115)
        if (rank === 2) noise(2900, 0.24, 0.11, 'bandpass', 0.2, 960)
        break
      }
      case 'step':
        noise(320, 0.04, request.bus === 'self' ? 0.10 : 0.18, 'lowpass')
        tone(this.step++ % 2 === 0 ? 87 : 93, 0.04, 0.09)
        break
      case 'reload': {
        const duration = params.weapons[request.weapon ?? 1]?.reloadSec || 2.2
        sample(this.latch, reloadLatch.rate, reloadLatch.weight)
        sample(this.latch, 0.78, 0.33, duration * 0.86)
        for (const [i, part] of [0, 0.45, 0.90].entries()) noise(1800 + 700 * i, 0.045, 0.17, 'bandpass', duration * part)
        break
      }
      case 'crack':
        sample(this.latch, 1.57, .28)
        tone(1150, .14, .095, 640, .01, 'triangle')
        noise(3200, .095, .19, 'bandpass', .01, 1420)
        break
      case 'breach':
        sample(this.breach, 1, .76)
        noise(2400, .24, this.breach ? .08 : .45, 'bandpass', .01, 420)
        tone(123, .18, .27, 53)
        if (!this.breach) sample(this.latch, .71, .46, .13)
        break
      case 'impact': noise(5100, 0.035, 0.075); break
      case 'interact': tone(700, 0.075, 0.14, 480, 0, 'triangle'); break
      case 'beep': tone(1000, 0.06, 0.11, 1000, 0, 'square'); break
      case 'blast': noise(4000, 1.2, 0.68, 'lowpass', 0, 80); tone(50, 1.05, 0.42, 34); break
      case 'plant': tone(520, 0.095, 0.19); tone(780, 0.22, 0.20, 780, 0.07); break
      case 'defuse': tone(780, 0.10, 0.19); tone(520, 0.26, 0.20, 650, 0.07); break
      case 'start': tone(610, 0.20, 0.17, 760); tone(900, 0.30, 0.14, 900, 0.10); break
      case 'win':
      case 'loss': {
        if (request.sound === 'win') {
          const final = request.chain === 2
          sample(this.roar.victory, final ? 0.88 : 1.1, final ? 0.64 : 0.48, 0.14)
          if (final) sample(this.roar.crystal, 0.66, 0.21, 0.42)
        }
        const frequencies = request.sound === 'win' ? [392, 493.88, 587.33] : [392, 466.16, 587.33]
        for (const [i, freq] of frequencies.entries()) tone(freq, 0.44, 0.13, freq, i * 0.075, 'triangle')
        break
      }
      case 'pulse': tone(460, 0.32, 0.16, 1450); tone(920, 0.45, 0.09, 2900, 0.1); break
      case 'smoke': noise(1150, 0.84, 0.25, 'lowpass', 0, 290); tone(122, 0.26, 0.12, 64); break
      case 'trap': sample(this.latch, 0.86, 0.31); tone(1130, 0.12, 0.10, 720); break
      case 'ping': tone(1430, 0.18, 0.12, 960); break
      case 'ui': sample(this.latch, 1.13, 0.21); tone(660, 0.055, 0.08, 760); break
    }
    this.voices.add(voice)
  }

  reset() {
    this.lastScene = undefined
    for (const voice of this.voices) this.release(voice)
    this.radio?.reset()
    this.pending.length = 0
    this.recent.clear()
  }

  dispose() {
    this.reset()
    for (const node of Object.values(this.buses ?? {})) node.disconnect()
    this.master?.disconnect()
    this.compressor?.disconnect()
    void this.context?.close().catch(() => {})
  }
}
