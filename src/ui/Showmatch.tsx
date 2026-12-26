import { Activity, ArrowLeft, AudioLines, Camera, ChevronRight, Eye, FastForward, Pause, Play, Radio,
  RotateCcw, SkipForward, Volume2, VolumeX } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Sfx } from '../audio/sfx'
import { decodeEvents, layout, locateShots } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { summarizeMatch } from '../game/ledger'
import type { MatchSummary } from '../game/ledger'
import { ReelRecorder } from '../game/reel'
import type { Reel } from '../game/reel'
import type { Settings } from '../game/settings'
import { mapData, params } from '../game/sim'
import { advance, botMatch, Director, Observer, orbit, playerNames, showSeed, tickMs } from '../lab/arena'
import { FrameMeter } from '../lab/timing'
import type { GameRenderer, ShotCamera } from '../render/renderer'
import { YardPlan } from './FieldGuide'
import { Medal, RoundFinish } from './Highlights'
import { Insignia } from './Brand'
import './showmatch.css'

const { phase, eventKind: k, playerFlags: flags, bombState } = layout
const speeds = [.5, 1, 2, 4, 8]
const phases = ['Buy', 'Live', 'Planted', 'Round over', 'Final']
const digits = (n: number) => String(n).padStart(2, '0')
const clock = (s: number) => Math.floor(s / 60) + ':' + digits(s % 60)

const reasons: Record<number, string> = {
  [layout.reason.elimination]: 'Team eliminated', [layout.reason.time]: 'Sites held until time ran out',
  [layout.reason.explosion]: 'Charge detonated', [layout.reason.defuse]: 'Charge defused',
}

const openings = {
  decider: { kicker: 'Match point · Round 13', title: 'Winner takes all', action: 'Watch decider' },
  showmatch: { kicker: 'Showmatch · Local bots', title: 'First to ' + params.round.winsRequired, action: 'Watch showmatch' },
}
/** Frame the real spawn lineup while the viewer is deciding whether to play the broadcast. */
function lineup(deciding: boolean): ShotCamera {
  const aspect = innerWidth / Math.max(innerHeight, 1)
  if (aspect < 1) return deciding
    ? { eye: [-1.53, 1.37, -18.23], target: [-2, 0.9, -21], fov: 43 }
    : { eye: [-2.68, 1.24, 18.45], target: [-2, 0.86, 22], fov: 40 }
  const widen = Math.max(1, Math.min(1.38, 1.72 / aspect))
  return deciding
    ? { eye: [-1.3, 1.68, -18.3], target: [-1.85, 0.95, -21.54], fov: 47 * widen }
    : { eye: [-4.58, 0.69, 17.86], target: [-2.07, 1.03, 21], fov: 43 * widen }
}
const sideOf = (view: GameView, def: boolean) => view.players.filter(p => !!(p.flags & flags.def) === def)
const scopedIn = (view: GameView, slot: number) => {
  const p = view.players.find(p => p.slot === slot)
  return !!p && p.hp > 0 && !!(p.flags & flags.scoped) && !!params.weapons[p.weaponId]?.scope
}

interface Broadcast {
  view: GameView; tick: number; aerial: boolean; actual: number; frame: number; fps: number; p95: number
  chain: number; medal?: { head: boolean; name: string; at: number; slot: number; rank: number }
  ticker?: { text: string; at: number }
}

/** Alive counts, a last player's name, and the charge. Times are simulation seconds. */
function Situation({ view }: { view: GameView }) {
  const h = view.header
  const atk = sideOf(view, false).filter(p => p.hp > 0)
  const def = sideOf(view, true).filter(p => p.hp > 0)
  const clutch = atk.length > 0 && def.length > 0 && (atk.length === 1 || def.length === 1)
  const planted = h.phase === phase.bombPlanted
  const planting = !planted && h.bombState === bombState.carried && h.plantProgress > 0
  const [x, , z] = h.bombPosition
  const site = mapData.sites.find(({ bounds: [ax, bx, az, bz] }) => x >= ax && x <= bx && z >= az && z <= bz)?.id ?? ''
  const progress = (planted ? h.defuseProgress : planting ? h.plantProgress : 0) / 255
  const label = planting ? 'Planting' : progress > 0 ? 'Defusing' : 'Charge set'
  const total = planting ? params.bomb.plantSec : params.bomb.defuseSec
  return <div class="ep-situation">
    <div class={'ep-alive' + (clutch ? ' clutch' : '')} aria-label={atk.length + ' attackers, ' + def.length + ' defenders alive'}>
      {clutch && atk.length === 1 && <bdi>{playerNames[atk[0].slot]}</bdi>}
      <b>{atk.length}</b><small>v</small><b>{def.length}</b>
      {clutch && def.length === 1 && <bdi>{playerNames[def[0].slot]}</bdi>}
    </div>
    {(planted || planting) && <div class={'ep-charge' + (planting ? '' : ' def')}>
      <span>{label}</span><b>{site}</b>{progress > 0 && <time>{(total * (1 - progress)).toFixed(1)}</time>}
      {progress > 0 && <div role="progressbar" aria-label={label + ' ' + site} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}><i style={{ transform: 'scaleX(' + progress + ')' }} /></div>}
    </div>}
  </div>
}

export function Showmatch({ graphics, settings, onExit, music, toggleMusic, onArchive, preview, onWatch }: {
  preview?: 'decider' | 'showmatch'; onWatch?: () => void
  graphics: GameRenderer; settings: Settings; onExit: () => void; music: boolean; toggleMusic: () => void
  onArchive: (summary: MatchSummary, reel?: Reel) => void
}) {
  const [key, reboot] = useState(0)
  const [frame, setFrame] = useState<Broadcast>()
  const [error, setError] = useState('')
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [choice, setChoice] = useState(-1)
  const [clean, setClean] = useState(false)
  const [sound, setSound] = useState(true)
  const [details, setDetails] = useState(false)
  const [final, setFinal] = useState<{ summary: MatchSummary; reel?: Reel }>()
  // A shared link opens on a still frame. Playback and audio both wait for the viewer's gesture.
  const [opening] = useState(preview)
  const [held, setHeld] = useState(!!preview)
  const holding = useRef(held)
  const controls = useRef({ paused, speed, choice, sound })
  controls.current = { paused, speed, choice, sound }
  const skip = useRef<'play' | 'last'>()
  const audio = useRef<Sfx>()
  const reset = () => {
    skip.current = undefined
    setChoice(-1)
    setPaused(false)
    setFinal(undefined)
    setFrame(undefined)
    setError('')
    reboot(n => n + 1)
  }
  const watch = () => {
    if (!holding.current || !frame || error) return
    holding.current = false
    onWatch?.()
    if (sound) void audio.current?.resume()
    setHeld(false)
  }
  const play = useRef(watch)
  play.current = watch

  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || e.defaultPrevented) return
      if (e.code === 'Escape') { if (clean) setClean(false); else onExit() }
      if (holding.current) {
        if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) { play.current(); e.preventDefault() }
        return
      }
      if (e.code === 'KeyH') setClean(v => !v)
      if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) { setPaused(v => !v); e.preventDefault() }
      if (e.code === 'KeyN') { skip.current = 'play'; setPaused(false) }
      if (/^Digit[0-6]$/.test(e.code)) setChoice(Number(e.code.slice(-1)) - 1)
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [clean, onExit])

  useEffect(() => {
    let disposed = false
    let raf = 0
    let actor: Observer | undefined
    let director: Director | undefined
    const fail = (cause: unknown) => {
      if (disposed) return
      audio.current?.reset()
      setClean(false)
      setError(cause instanceof Error && cause.message ? cause.message : 'Unable to start the showmatch.')
    }
    const begin = async () => {
      const sim = await botMatch(showSeed)
      if (disposed) { sim.game.free(); return }
      const show = actor = new Observer(sim, graphics)
      const future = await botMatch(showSeed)
      if (disposed) { future.game.free(); return }
      const cuts = director = new Director(future)
      const sfx = audio.current = new Sfx(settings, show.los, 'caster')
      if (controls.current.sound && !holding.current) void sfx.resume()
      const game = sim.game
      const meter = new FrameMeter()
      const recorder = new ReelRecorder(25)
      let wall = 0
      let acc = 0
      let previousDraw = -Infinity
      let selected = -1
      let done = false
      let wasScoped = false
      let drawnSize = ''
      let baking = false
      let still = false
      let ticker: Broadcast['ticker']
      let medal: Broadcast['medal']
      advance(sim, params.round.buySec * params.tickRate)
      const reduced = graphics.stats.reduced
      graphics.resetScene()
      if (holding.current && opening === 'decider') skip.current = 'last'
      const draw = (now: number) => {
        if (disposed) return
        try {
          const ctl = controls.current
          const gap = wall ? now - wall : 0
          const delta = Math.min(125, gap)
          wall = now
          if (document.hidden) {
            meter.reset()
            raf = requestAnimationFrame(draw)
            return
          }
          const jump = done ? undefined : skip.current
          skip.current = undefined
          const frozen = !jump && (ctl.paused || holding.current || done)
          // A still image is drawn again once on stopping, then only after a new camera, a resize, a hidden tab or finished clouds.
          const size = innerWidth + ' ' + innerHeight + ' ' + devicePixelRatio
          const clouds = graphics.stats.baking
          const stale = size !== drawnSize || clouds !== baking || gap > 500 || !still || selected !== ctl.choice
          still = frozen
          if (frozen) {
            meter.reset()
            if (!stale) {
              raf = requestAnimationFrame(draw)
              return
            }
          } else meter.frame(now)
          drawnSize = size
          baking = clouds
          selected = ctl.choice
          const events: GameEvent[] = []
          if (jump) {
            const here = game.view_tick()
            if (jump === 'last') {
              // The seed is a 13-round match. Read real phase changes and stop at the final live round.
              let h = sim.readView(0, 1).header
              for (let i = 0; i < 64 * 125 * 13 && h.phase !== phase.matchEnd; i++) {
                if (h.roundNo === 13 && h.phase !== phase.buy) break
                game.tick()
                const bytes = game.take_events()
                if (bytes.length && decodeEvents(bytes).some(e => e.kind === k.phaseChange)) h = sim.readView(0, 1).header
              }
              recorder.clear()
              show.kills.clear()
            } else show.seek(cuts.nextPlay(here), recorder)
            events.push(...decodeEvents(game.operations()))
            graphics.resetScene()
            show.resetCamera()
            sfx.reset()
            medal = ticker = undefined
            meter.reset()
            acc = 0
          } else if (!frozen) {
            acc += delta * ctl.speed
            const ticks = Math.floor(acc / tickMs)
            acc -= ticks * tickMs
            advance(sim, ticks, events)
          }
          const tick = game.view_tick()
          const ms = tick * tickMs + acc
          const stable = sim.readView(0, acc / tickMs)
          locateShots(stable, events)
          if (!frozen) recorder.push(stable, jump ? [] : events)
          const { slot, aerial } = cuts.follow(stable, ctl.choice)
          const view = slot === 0 ? stable : sim.readView(slot, acc / tickMs)
          const camera = holding.current ? { ...lineup(opening === 'decider'), lineup: true } : aerial ? orbit(view, slot, ms, reduced) : undefined
          const { chain, aim, own } = show.draw(view, events, ms, camera)
          if (ctl.sound && !jump && !frozen) {
            const [x, y, z] = own.position
            const ear: Vec3 = [x, y + view.view.eyeHeight, z]
            sfx.frame(view, events, ear, aim.yaw, chain, { kills: show.kills, speed: ctl.speed })
          }
          for (const e of events) {
            if (e.kind === k.kill) {
              ticker = { text: playerNames[e.slotA] + (e.arg & 128 ? '  ◎  ' : '  ›  ') + playerNames[e.slotB], at: now }
              if (slot === e.slotA) medal = { at: now, slot, rank: chain, head: !!(e.arg & 128), name: playerNames[e.slotB] }
            }
            if (e.kind === k.planted) ticker = { at: now, text: 'CHARGE PLANTED' }
            if (e.kind === k.defused) ticker = { at: now, text: 'CHARGE DEFUSED' }
            if (e.kind === k.exploded) ticker = { at: now, text: 'DETONATION' }
            if (e.kind === k.phaseChange && e.arg === phase.buy) medal = ticker = undefined
          }
          if (ticker && now > ticker.at + 2450) ticker = undefined
          if (medal && (now > medal.at + 1780 || slot !== medal.slot || aerial)) medal = undefined
          const ended = view.header.phase === phase.matchEnd
          const scoped = !aerial && scopedIn(view, slot)
          const sight = scoped !== wasScoped
          wasScoped = scoped
          if (now > previousDraw + 64 || ended || frozen || sight || jump || events.some(e => e.kind === k.kill || e.kind === k.phaseChange)) {
            setFrame({ view, tick, actual: slot, aerial, fps: meter.fps, p95: meter.p95, frame: now, ticker, medal, chain })
            previousDraw = now
          }
          if (ended && !done) {
            done = true
            const summary = summarizeMatch(stable, { seed: showSeed, contentHash: game.content_hash(), nameOf: s => playerNames[s] })
            setFinal({ summary, reel: recorder.finish() })
            setClean(false)
          }
          raf = requestAnimationFrame(draw)
        } catch (cause) { fail(cause) }
      }
      raf = requestAnimationFrame(draw)
    }
    void begin().catch(fail)
    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      // A trapped WASM call can leave a game borrowed. Retry and Lobby must still work.
      for (const free of [() => director?.dispose(), () => actor?.sim.game.free()]) {
        try { free() } catch (cause) { console.warn('Showmatch cleanup', cause) }
      }
      audio.current?.dispose()
      audio.current = undefined
      graphics.resetScene()
    }
  }, [graphics, settings, key])

  const view = frame?.view
  const h = view?.header
  const me = view?.players.find(p => p.slot === frame?.actual)
  const result = h && h.phase >= phase.roundEnd && h.winner !== layout.winner.none
  const winner = h?.winner === layout.winner.def ? 'DEF' : 'ATK'
  const over = h?.phase === phase.matchEnd
  const card = held && opening ? openings[opening] : undefined
  return <section class={'ep-live' + (clean ? ' ep-clean' : '')} aria-label="Showmatch">
    {!error && frame && !frame.aerial && scopedIn(frame.view, frame.actual) &&
      <div class="scope" aria-label="Longbow scope"><div class="scope-lines" /></div>}
    {error ? <div class="ep-load ep-failed" role="alert"><Insignia /><div><strong>Broadcast interrupted</strong><p>{error}</p></div>
      <div><button class="ep-primary" onClick={reset}><RotateCcw />Retry</button><button onClick={onExit}><ArrowLeft />Lobby</button></div>
    </div> : !frame && <div class="ep-load" role="status"><Insignia />Opening the broadcast…</div>}
    <header><button onClick={onExit} aria-label="Exit showmatch"><ArrowLeft /><span>Lobby</span></button>
      <b><Radio /> SHOWMATCH</b>
      <button onClick={() => setDetails(!details)} aria-label="Frame metrics" aria-pressed={details}><Activity />{frame?.fps ? frame.fps.toFixed(0) : '—'} FPS</button>
    </header>
    {!error && frame && view && h && <>
      <div class="ep-cast-score"><b>ATK</b><strong>{h.scoreAtk}</strong>
        <span><small>R{digits(h.roundNo)}{!over && ' · ' + phases[h.phase]}</small>{over ? 'FINAL' : clock(Math.ceil(h.phaseTicksLeft / params.tickRate))}</span>
        <strong>{h.scoreDef}</strong><b>DEF</b></div>
      {!card && (h.phase === phase.live || h.phase === phase.bombPlanted) && <Situation view={view} />}
      {!card && <aside class="ep-cast-plan"><YardPlan view={view} /><strong>MIST YARD <span>3v3</span></strong></aside>}
      {details && <aside class="ep-cast-perf">
        <b>{graphics.backend.toUpperCase()} · {graphics.stats.width} × {graphics.stats.height}</b>
        <div>{frame.p95 ? frame.p95.toFixed(1) : '—'} ms · p95 frame</div>
        <div>{graphics.stats.drawCalls} draws · {Math.round(graphics.stats.triangles / 1000)}k tris</div>
        <div>{frame.tick.toLocaleString('en-US')} ticks · {params.tickRate} Hz</div>
        <div>{graphics.stats.effects} fields · {settings.fields && !graphics.stats.reduced ? 'SDF' : 'mesh'}</div>
        <div>LOCAL BOTS · SEED {showSeed}</div>
      </aside>}
      {frame.ticker && <div class={'ep-ticker' + (details ? ' low' : '')} key={'ticker-' + frame.ticker.at}>{frame.ticker.text}</div>}
      {result && <RoundFinish key={h.roundNo} won broadcast={winner} reason={reasons[h.reason] ?? ''} round={h.roundNo}
        ally={h.scoreAtk} enemy={h.scoreDef} final={Math.max(h.scoreAtk, h.scoreDef) === params.round.winsRequired} />}
      {frame.medal && !final && <Medal key={'medal-' + frame.medal.at} rank={frame.medal.rank || 1} name={frame.medal.name} head={frame.medal.head} />}
      {!frame.aerial && !result && me && me.hp > 0 && !scopedIn(view, me.slot) && <i class="ep-aimdot" />}
      {card ? <div class="ep-card" role="group" aria-label="Match preview">
        <small>{card.kicker}</small>
        <h1>{card.title}</h1>
        <div class="ep-card-sides">
          {[false, true].map(def => <div key={String(def)} class={def ? 'def' : 'atk'}><b>{def ? 'DEF' : 'ATK'}</b>
            <span>{sideOf(view, def).map(p => playerNames[p.slot]).join(' · ')}</span></div>)}
        </div>
        <button class="ep-primary" onClick={watch}><Play />{card.action}</button>
      </div> : <>
      <aside class="ep-lineup">{view.players.map(p =>
        <button key={p.slot} class={p.flags & flags.def ? 'def' : 'atk'} disabled={p.hp <= 0} aria-pressed={p.slot === frame.actual}
          onClick={() => setChoice(p.slot)}><small>{p.slot + 1}</small><b>{playerNames[p.slot]}</b><span>{p.hp || '—'}</span>
          <i style={{ width: p.hp + '%' }} /></button>)}</aside>
      <div class="ep-focus"><Camera />{frame.aerial ? 'Sky cam' : playerNames[frame.actual] + ' / ' + params.weapons[me?.weaponId ?? 0].name}
        <small>{choice === -1 ? 'AUTO' : choice === -2 ? 'TRACK' : 'POV'}</small></div>
      </>}
    </>}
    {!held && !error && <div class="ep-cast-controls">
      {final ? <>
        <button onClick={reset}><RotateCcw />Restart</button>
        <button class="ep-primary" onClick={() => onArchive(final.summary, final.reel)}>Match report <ChevronRight /></button>
      </> : <>
        <button aria-label={paused ? 'Resume' : 'Pause'} onClick={() => setPaused(!paused)}>{paused ? <Play /> : <Pause />}</button>
        <button aria-label="Playback speed" onClick={() => setSpeed(speeds[(speeds.indexOf(speed) + 1) % speeds.length])}>{speed}×</button>
        <button aria-label="Next play" onClick={() => { skip.current = 'play'; setPaused(false) }}><SkipForward /><span>Next play</span></button>
        <button aria-label="Deciding round" disabled={h?.roundNo === 13} onClick={() => { skip.current = 'last'; setPaused(false) }}><FastForward /><span>Decider</span></button>
        <button aria-label="Auto director" aria-pressed={choice === -1} onClick={() => setChoice(-1)}><Camera /><span>Director</span></button>
        <button aria-label="Sky cam" aria-pressed={choice === -2} onClick={() => setChoice(-2)}>Sky</button>
      </>}
      <button aria-label="Match sound" title="Match sound · English commentary at 1× or slower" aria-pressed={sound} onClick={() => {
        if (!sound) void audio.current?.resume()
        else audio.current?.reset()
        setSound(!sound)
      }}>{sound ? <Volume2 /> : <VolumeX />}</button>
      <button aria-label="Music" aria-pressed={music} onClick={toggleMusic}><AudioLines /></button>
      <button aria-label="Clean feed" title="Hide interface (H)" onClick={() => setClean(true)}><Eye /></button>
    </div>}
    {clean && <button class="ep-restore" aria-label="Show controls" onClick={() => setClean(false)}><Eye /> H</button>}
  </section>
}
