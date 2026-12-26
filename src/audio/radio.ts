import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import type { Settings } from '../game/settings'
import { params } from '../game/sim'
import { broadcastCalls, broadcastMarks } from './commentary'
import type { CastCue } from './commentary'
import { radioCues, radioMarks } from './cues'
import type { RadioCue } from './cues'

type Locale = keyof typeof radioMarks
const { phase, playerFlags: flags } = layout

export async function decodeMedia(context: AudioContext, name: string) {
  const response = await fetch(import.meta.env.BASE_URL + 'media/' + name)
  if (!response.ok) throw new Error('Audio unavailable')
  return context.decodeAudioData(await response.arrayBuffer())
}

/** Read the authoritative state, so a duplicate event or a dropped packet can't repeat a call. */
export class PlayByPlay {
  private phase = -1
  private round = -1
  private alive = 0

  cues({ header: h, players }: GameView): RadioCue[] {
    const local = players.find(p => p.slot === h.localSlot)
    if (!local) return []
    const side = local.flags & flags.def
    const allies = players.reduce((n, p) => n + Number(p.hp > 0 && (p.flags & flags.def) === side), 0)
    const won = h.winner === (side ? layout.winner.def : layout.winner.atk)
    const next: RadioCue[] = []
    if (this.phase !== h.phase || this.round !== h.roundNo) {
      switch (h.phase) {
        case phase.buy:
          if (h.roundNo === params.round.sideSwapAfter + 1) next.push('swap')
          if (Math.max(h.scoreAtk, h.scoreDef) === params.round.winsRequired - 1) next.push('point')
          break
        case phase.live: next.push(side ? 'defend' : 'attack'); break
        case phase.bombPlanted: next.push('plant'); break
        case phase.roundEnd:
          if (h.reason === layout.reason.defuse) next.push('defuse')
          next.push(won ? 'win' : 'loss')
          break
        case phase.matchEnd: next.push(won ? 'success' : 'fail'); break
      }
    } else if (this.alive > 1 && allies === 1 && local.hp > 0 &&
      (h.phase === phase.live || h.phase === phase.bombPlanted)) next.push('last')
    this.round = h.roundNo
    this.phase = h.phase
    this.alive = allies
    return next
  }
}

export class Radio {
  private calls = new PlayByPlay()
  private buffers = new Map<Locale | 'caster', Promise<AudioBuffer>>()
  private current: AudioBufferSourceNode[] = []
  private sequence = 0
  private gain: GainNode
  constructor(private readonly ctx: AudioContext, output: AudioNode, private readonly settings: Settings,
    private readonly caster = false) {
    this.gain = ctx.createGain()
    this.gain.connect(output)
    this.preload()
  }

  private get track() {
    return this.caster && this.settings.radio !== 'off' ? 'caster' : this.settings.radio
  }

  preload() {
    const lang = this.track
    if (lang === 'off' || this.buffers.has(lang)) return
    const request = decodeMedia(this.ctx, lang === 'caster' ? 'caster.mp3' : 'radio-' + lang + '.mp3')
    this.buffers.set(lang, request)
    void request.catch(() => this.buffers.delete(lang))
  }

  frame(view: GameView, commentary?: CastCue) {
    const lang = this.track
    const cues = this.caster ? (commentary ? [commentary] : []) : this.calls.cues(view)
    const now = this.ctx.currentTime
    this.gain.gain.setTargetAtTime(lang === 'off' ? 0 : this.settings.volume * this.settings.radioVolume * 0.71, now, 0.03)
    if (!cues.length || lang === 'off') return
    this.clear()
    const sequence = this.sequence
    this.buffers.get(lang)?.then(buffer => {
      if (this.ctx.state !== 'running' || sequence !== this.sequence || this.ctx.currentTime - now > (this.caster ? 1.2 : 0.65)) return
      let at = this.ctx.currentTime + 0.075
      for (const cue of cues) {
        const i = lang === 'caster' ? broadcastCalls.findIndex(c => c[0] === cue) : radioCues.indexOf(cue as RadioCue)
        if (i < 0) continue
        const marks = lang === 'caster' ? broadcastMarks : radioMarks[lang]
        const offset = marks[i]
        const duration = marks[i + 1] - offset
        const voice = this.ctx.createBufferSource()
        voice.buffer = buffer
        voice.connect(this.gain)
        voice.start(at, offset, duration)
        this.current.push(voice)
        voice.onended = () => { voice.disconnect() }
        at += duration + 0.06
      }
    }).catch(() => { /* The original synthesized game cues remain available offline. */ })
  }

  private clear() {
    this.sequence++
    for (const node of this.current) { node.stop(); node.disconnect() }
    this.current.length = 0
  }

  reset() {
    this.clear()
    this.calls = new PlayByPlay()
  }
}
