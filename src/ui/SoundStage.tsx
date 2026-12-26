import { ArrowLeft, Crosshair, Pause, Play, Repeat, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Settings } from '../game/settings'
import { LocalSim } from '../game/sim'
import { clearMap, clock, drawOverview, drawPlot, drawScope, drawYard, scopeBox, signed, SPAN, timeWindow, WAVE_SPEED, yard } from '../lab/audioDraw'
import { loadClip, StageAudio } from '../lab/audioEngine'
import type { Shot } from '../lab/audioEngine'
import { Picture } from '../lab/audioPicture'
import { direction, ear, emitters, muzzle, nearestSpot, OCCLUDED_GAIN, OCCLUDED_HZ, place, standable } from '../lab/audioSpatial'
import type { Spot } from '../lab/audioSpatial'
import { ROWS, toDb } from '../lab/audioSpectrum'
import { tracks } from '../lab/audioTracks'
import './soundStage.css'

const gainDb = (gain: number) => signed(toDb(gain * gain), 1) + ' dB'
/** Meter and peak-hold fall rates, in stored levels per second. */
const FALL = 260
const HOLD_FALL = 55
const REPEAT_GAP = 0.45
const shelves = (['Music', 'Radio', 'Effect'] as const).map(kind => tracks.filter(track => track.kind === kind))

/** Clips decode once and stay for the life of the screen. */
class Clips {
  private readonly abort = new AbortController()
  private readonly loads = new Map<string, Promise<AudioBuffer>>()

  get(file: string) {
    let load = this.loads.get(file)
    if (!load) {
      load = loadClip(file, this.abort.signal)
      this.loads.set(file, load)
      load.catch(() => this.loads.delete(file))
    }
    return load
  }

  dispose() { this.abort.abort() }
}

export function SoundStage({ settings, onExit }: { settings: Settings; onExit: () => void }) {
  const [index, setIndex] = useState(0)
  const [ready, setReady] = useState<{ id: string; buffer: AudioBuffer; picture: Picture }>()
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [follow, setFollow] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [volume, setVolume] = useState(settings.volume)
  const [muted, setMuted] = useState(false)
  const [listener, setListener] = useState(() => nearestSpot({ x: 2, z: -8.5 }))
  const [source, setSource] = useState(() => nearestSpot({ x: -16, z: -4 }))
  const [facing, setFacing] = useState(0)
  const [emitterId, setEmitterId] = useState(emitters[0].id)
  const [repeat, setRepeat] = useState(false)
  const [demoNotice, setDemoNotice] = useState('')
  const [sim, setSim] = useState<LocalSim>()
  const [heard, setHeard] = useState(0)
  const [, refresh] = useState(0)

  const root = useRef<HTMLElement>(null)
  const scope = useRef<HTMLCanvasElement>(null)
  const overview = useRef<HTMLCanvasElement>(null)
  const field = useRef<HTMLCanvasElement>(null)
  const plot = useRef<HTMLCanvasElement>(null)
  const seekbar = useRef<HTMLInputElement>(null)
  const time = useRef<HTMLSpanElement>(null)
  const out = useRef<HTMLDivElement>(null)
  const engine = useRef<StageAudio>()
  const clips = useRef<Clips>()
  const pictures = useRef(new Map<string, Picture>())
  const pointer = useRef<{ x: number; y: number }>()
  const fired = useRef<{ shot: Shot; spot: Spot; radius: number }>()
  const wake = useRef(() => {})
  const left = useRef(false)

  const track = tracks[index]
  const loaded = ready?.id === track.id ? ready : undefined
  const playing = Boolean(engine.current?.playing)
  const emitter = emitters.find(e => e.id === emitterId)!
  const yaw = -facing * Math.PI / 180
  const clear = sim ? sim.game.los(...ear(listener), ...muzzle(source)) : true
  const placement = place(listener, yaw, source, emitter.radius, clear)
  const shot = fired.current?.shot

  const leave = () => {
    if (left.current) return
    left.current = true
    engine.current?.halt()
    onExit()
  }

  const toggle = async () => {
    const audio = engine.current
    if (!audio || !loaded) return
    if (audio.playing) {
      audio.pause()
      refresh(n => n + 1)
      return
    }
    setRepeat(false)
    setNotice('')
    try { await audio.play(loaded.buffer, track.loop) }
    catch { setNotice('The browser did not start audio. Press play again.') }
  }

  const seek = (at: number) => {
    if (!loaded) return
    engine.current?.seek(loaded.buffer, track.loop, Math.max(0, Math.min(loaded.buffer.duration, at)))
    wake.current()
  }

  const busy = useRef(false)
  // A release can arrive before the last drag step has rendered.
  const aim = useRef(source)
  const moveSource = (spot: Spot) => { aim.current = spot; setSource(spot) }
  const fire = async () => {
    const from = aim.current
    const audio = engine.current
    if (!audio || !sim || busy.current) return
    const at = place(listener, yaw, from, emitter.radius, sim.game.los(...ear(listener), ...muzzle(from)))
    if (!at.audible) {
      audio.pause()
      audio.stopShot()
      fired.current = undefined
      setDemoNotice('Out of range. In a match you would hear nothing.')
      refresh(n => n + 1)
      return
    }
    busy.current = true
    try {
      const next = await audio.fire(await clips.current!.get(emitter.clip), emitter, at)
      if (next) {
        fired.current = { shot: next, spot: from, radius: emitter.radius }
        setDemoNotice('')
        refresh(n => n + 1)
      }
    } catch {
      setRepeat(false)
      setDemoNotice('The shot could not play. Try again.')
    } finally { busy.current = false }
  }

  const shift = (step: 1 | -1) => {
    const at = engine.current?.position() ?? 0
    const calls = track.calls ?? []
    // Going back from the first half second of a call lands on the one before it.
    const target = step > 0 ? calls.find(c => c.at > at + 0.02) : calls.findLast(c => c.at < at - 0.5)
    if (target) seek(target.at)
    else if (step < 0) seek(0)
  }

  // The loop and window listeners outlive a render, so they read the latest values here.
  const view = { track, loaded, follow, listener, source, yaw, emitter, placement, repeat, fire, toggle, leave }
  const scene = useRef(view)
  scene.current = view

  useLayoutEffect(() => {
    engine.current = new StageAudio(settings.effectsVolume, () => refresh(n => n + 1))
    clips.current = new Clips()
    root.current?.focus({ preventScroll: true })
    return () => {
      engine.current?.dispose()
      clips.current?.dispose()
      engine.current = undefined
    }
  }, [settings])

  useEffect(() => {
    let gone = false
    let made: LocalSim | undefined
    void LocalSim.create(1).then(next => {
      if (gone) return next.game.free()
      made = next
      setSim(next)
    }).catch(() => { if (!gone) setDemoNotice('The map could not load, so the demo is off. Reload the page to retry.') })
    for (const { clip } of emitters) clips.current?.get(clip).catch(() => {})
    return () => {
      gone = true
      made?.game.free()
    }
  }, [])

  useEffect(() => {
    let gone = false
    setNotice('')
    void clips.current?.get(track.file).then(buffer => {
      if (gone) return
      let picture = pictures.current.get(track.id)
      if (!picture) pictures.current.set(track.id, picture = new Picture(buffer))
      setHeard(Math.floor(picture.heardCount / picture.columns * 100))
      setReady({ id: track.id, buffer, picture })
    }).catch(() => { if (!gone) setNotice(track.title + ' could not load.') })
    return () => { gone = true }
  }, [track, attempt])

  useEffect(() => { engine.current?.setVolume(muted ? 0 : volume) }, [volume, muted])

  const zone = useRef<{ key: string; canvas: HTMLCanvasElement }>()
  useEffect(() => {
    let frame = 0
    let last = 0
    let settleAt = 0
    let nextShot = 0
    let shown = -1
    const meter = new Float32Array(ROWS)
    const peaks = new Float32Array(ROWS)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const draw = (stamp: number) => {
      frame = 0
      const audio = engine.current
      if (!audio) return
      const state = scene.current
      const dt = Math.min(0.1, (stamp - last) / 1000)
      last = stamp
      const picture = state.loaded?.picture
      let again = picture?.draft(6) ?? false

      const tap = picture && audio.tap()
      if (tap) {
        picture.listen(tap.samples, tap.now, tap.run)
        if (audio.playing) picture.snapshot(tap.samples)
      }
      if (audio.playing) settleAt = stamp + 900
      for (let row = 0; row < ROWS; row++) {
        const level = audio.playing && picture ? picture.now[row] : 0
        meter[row] = Math.max(level, meter[row] - FALL * dt)
        peaks[row] = Math.max(meter[row], peaks[row] - HOLD_FALL * dt)
      }
      again ||= stamp < settleAt || peaks.some(level => level > 0)

      audio.measure()
      const current = fired.current
      const now = audio.context?.currentTime ?? 0
      if (current && now < current.shot.began + current.shot.duration + current.radius / WAVE_SPEED) again = true
      if (state.repeat) {
        again = true
        if (current && !current.shot.done) nextShot = stamp + REPEAT_GAP * 1000
        else if (stamp > nextShot) {
          nextShot = stamp + 1000
          void state.fire()
        }
      }

      const position = audio.position()
      if (scope.current) drawScope(scope.current, { picture, track: state.track, position, follow: state.follow,
        pointer: pointer.current, meter, peaks })
      if (overview.current) drawOverview(overview.current, picture, position, state.follow)
      if (field.current) drawYard(field.current, { zone: zone.current?.canvas, listener: state.listener, source: state.source,
        yaw: state.yaw, radius: state.emitter.radius, placement: state.placement, shot: current?.shot,
        origin: current, now, still })
      if (plot.current) drawPlot(plot.current, current?.shot)

      if (time.current) time.current.textContent = picture
        ? clock(position, picture.duration < 3 ? 2 : 1) + ' / ' + clock(picture.duration, picture.duration < 3 ? 2 : 1) : '–'
      if (seekbar.current) {
        seekbar.current.value = String(position)
        seekbar.current.setAttribute('aria-valuetext', position.toFixed(1) + ' seconds')
      }
      const levels = audio.levels()
      const bars = out.current?.children
      if (bars) levels.forEach((level, side) => {
        const amount = Math.max(0, Math.min(1, (toDb(level * level) + 60) / 60))
        ;(bars[side] as HTMLElement).style.setProperty('--level', amount.toFixed(3))
        if (amount > 0) again = true
      })
      if (picture) {
        const share = Math.floor(picture.heardCount / picture.columns * 100)
        if (share !== shown) setHeard(shown = share)
      }
      if (again) frame = requestAnimationFrame(draw)
    }
    wake.current = () => { if (!frame && !document.hidden) frame = requestAnimationFrame(draw) }
    const resize = new ResizeObserver(() => wake.current())
    for (const canvas of [scope, overview, field, plot]) if (canvas.current) resize.observe(canvas.current)

    const hide = () => {
      if (!document.hidden) return wake.current()
      cancelAnimationFrame(frame)
      frame = 0
      engine.current?.halt()
      setRepeat(false)
      refresh(n => n + 1)
    }
    const quiet = () => { engine.current?.halt(); setRepeat(false) }
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.code === 'Escape') {
        event.preventDefault()
        scene.current.leave()
      } else if (event.code === 'KeyM') setMuted(value => !value)
      // A chosen recording has nothing left to press, so Space plays it.
      else if (event.code === 'Space' && !(event.target instanceof HTMLSelectElement ||
        event.target instanceof HTMLButtonElement && event.target.ariaChecked !== 'true')) {
        event.preventDefault()
        void scene.current.toggle()
      }
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', quiet)
    window.addEventListener('keydown', key)
    return () => {
      cancelAnimationFrame(frame)
      wake.current = () => {}
      resize.disconnect()
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', quiet)
      window.removeEventListener('keydown', key)
    }
  }, [])

  // Every render can change something a canvas shows.
  useLayoutEffect(() => {
    if (sim) {
      const key = listener.x + ',' + listener.z
      if (zone.current?.key !== key) {
        const from = ear(listener)
        zone.current = { key, canvas: clearMap((x, z) => sim.game.los(...from, ...muzzle({ x, z }))) }
      }
    }
    wake.current()
  })

  const pick = (next: number) => {
    if (next === index) return
    engine.current?.clear()
    pointer.current = undefined
    setIndex(next)
  }

  const browse = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    const last = tracks.length - 1
    const next = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowDown: index + 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const to = (next + tracks.length) % tracks.length
    pick(to)
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to].focus()
  }

  const scopePoint = (event: PointerEvent) => {
    const rect = scope.current!.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  const jump = (event: PointerEvent) => {
    if (!loaded || event.button) return
    const canvas = scope.current!
    const { x, y } = scopePoint(event)
    const box = scopeBox(canvas.clientWidth, canvas.clientHeight, parseFloat(getComputedStyle(canvas).fontSize))
    if (x < box.x || x > box.x + box.w || y > box.y + box.h) return
    const [start, length] = timeWindow(loaded.buffer.duration, engine.current?.position() ?? 0, follow)
    seek(start + (x - box.x) / box.w * length)
  }

  const spotAt = (event: PointerEvent): Spot => {
    const rect = field.current!.getBoundingClientRect()
    return { x: yard.x + (event.clientX - rect.left) / rect.width * yard.w, z: yard.z + (event.clientY - rect.top) / rect.height * yard.h }
  }
  const handle = (who: 'source' | 'listener') => {
    const spot = who === 'source' ? source : listener
    const move = who === 'source' ? moveSource : setListener
    const name = who === 'source' ? 'Shooter' : 'You'
    return {
      type: 'button' as const, class: 'ss-mark ss-' + who, disabled: !sim,
      style: { left: (spot.x - yard.x) / yard.w * 100 + '%', top: (spot.z - yard.z) / yard.h * 100 + '%' },
      'aria-label': name + ', ' + Math.round(spot.x) + ' east, ' + Math.round(-spot.z) + ' north. Arrow keys move' +
        (who === 'source' ? ', Enter fires.' : '.'),
      onPointerDown: (event: PointerEvent) => {
        if (event.button) return
        ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      },
      onPointerMove: (event: PointerEvent) => {
        if (!(event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) return
        const next = spotAt(event)
        if (standable(next)) move(next)
      },
      onKeyDown: (event: KeyboardEvent) => {
        const step = event.shiftKey ? 0.25 : 1
        const [dx, dz] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key] ?? [0, 0]
        if (!dx && !dz) return
        event.preventDefault()
        const next = { x: spot.x + dx, z: spot.z + dz }
        if (standable(next)) move(next)
      },
      // Fires for a click, for the release after a drag, and for Enter or Space.
      onClick: who === 'source' ? () => { if (!repeat) void fire() } : undefined,
    }
  }

  const measured = shot?.done && shot.dryEnergy > 0 ? toDb(shot.earEnergy / shot.dryEnergy) : undefined
  const canPlay = Boolean(loaded)
  return <main class="ss" ref={root} tabIndex={-1} aria-label="Sound stage">
    <header>
      <button type="button" onClick={leave}><ArrowLeft aria-hidden="true" />Back</button>
      <h1>Sound stage</h1>
      <p>Plays the game’s own files on this device. No microphone, no uploads.</p>
    </header>

    <section class="ss-deck" aria-label="Spectrogram">
      <div class="ss-reel">
        <div class="ss-tabs" role="radiogroup" aria-label="Recording" onKeyDown={browse}>
          {shelves.map(shelf => <div key={shelf[0].kind}>
            {shelf.map(item => <button type="button" role="radio" key={item.id} data-track={item.id} title={item.title}
              aria-checked={item === track} tabIndex={item === track ? 0 : -1} onClick={() => pick(tracks.indexOf(item))}>{item.tab}</button>)}
          </div>)}
        </div>
        <span class="ss-tag" title="Shipped files, measured while they play">Actual audio</span>
      </div>
      <div class="ss-scope">
        <canvas ref={scope} role="img" aria-label={'Spectrogram of ' + track.title + ', 40 Hz to 20 kHz on a log scale. Use the position slider to seek.'}
          onPointerMove={event => { pointer.current = scopePoint(event); wake.current() }}
          onPointerLeave={() => { pointer.current = undefined; wake.current() }} onPointerDown={jump} />
        {!loaded && <p role="status">{notice || 'Decoding ' + track.title + '…'}
          {notice && <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button>}</p>}
      </div>
      <div class="ss-over">
        <canvas ref={overview} aria-hidden="true" />
        <input ref={seekbar} type="range" min="0" max={loaded?.buffer.duration ?? 1} step="any" disabled={!canPlay} aria-label="Position"
          onInput={event => seek(Number(event.currentTarget.value))}
          onKeyDown={event => {
            const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
            if (!way || !loaded) return
            event.preventDefault()
            seek((engine.current?.position() ?? 0) + way * Math.min(1, loaded.buffer.duration / 20))
          }} />
      </div>
      <div class="ss-transport">
        {track.calls && <button type="button" class="ss-icon" disabled={!canPlay} aria-label="Previous call" title="Previous call" onClick={() => shift(-1)}><SkipBack /></button>}
        <button type="button" class="ss-play" disabled={!canPlay} aria-keyshortcuts="Space" onClick={() => void toggle()}>
          {playing ? <Pause aria-hidden="true" fill="currentColor" /> : <Play aria-hidden="true" fill="currentColor" />}{playing ? 'Pause' : 'Play'}</button>
        {track.calls && <button type="button" class="ss-icon" disabled={!canPlay} aria-label="Next call" title="Next call" onClick={() => shift(1)}><SkipForward /></button>}
        <div class="ss-title"><b>{track.title}</b><small>{track.use && <span>{track.use}</span>}<span>{track.id === 'breakwater' ? <>
          <a target="_blank" rel="noreferrer" href="https://acemusic.ai">ACE Music</a> v1 Flash</> : track.credit}</span></small></div>
        <span class="ss-time" ref={time} />
        <div class="ss-volume">
          <button type="button" class="ss-icon" aria-label="Mute" title="Mute (M)" aria-pressed={muted} aria-keyshortcuts="M" onClick={() => setMuted(!muted)}>
            {muted || !volume ? <VolumeX /> : <Volume2 />}</button>
          <input type="range" min="0" max="1" step="0.01" value={volume} aria-label="Volume"
            onInput={event => { setVolume(Number(event.currentTarget.value)); setMuted(false) }} />
          <div class="ss-out" ref={out} aria-hidden="true" title="Output level, left and right"><i /><i /></div>
        </div>
      </div>
      <div class="ss-key">
        <span class="ss-live">Measured as it plays <b>{heard}%</b></span><span class="ss-file">Not played yet, read from file</span>
        <button type="button" aria-pressed={follow} disabled={(loaded?.buffer.duration ?? 0) <= SPAN} onClick={() => setFollow(!follow)}>
          {follow && (loaded?.buffer.duration ?? SPAN + 1) > SPAN ? 'Show whole file' : (loaded?.buffer.duration ?? 0) > SPAN ? 'Follow playhead' : 'Whole file shown'}</button>
        {loaded && notice && <em role="status">{notice}</em>}
      </div>
    </section>

    <section class="ss-yard" aria-label="Spatial audio demo">
      <div class="ss-reel"><h2>Where did that come from?</h2><span class="ss-tag ss-demo" title="Staged positions, match map and mixing rules">Demo</span></div>
      <div class="ss-map">
        <div class="ss-field">
          <canvas ref={field} role="img" aria-label="Mist Yard from above. Teal ground is in your line of sight."
            onClick={event => { const next = spotAt(event as unknown as PointerEvent); if (sim && standable(next)) { moveSource(next); if (!repeat) void fire() } }} />
          <button {...handle('listener')}><span>You</span></button>
          <button type="button" class="ss-mark ss-turn" role="slider" aria-label="Direction you face" title="Drag to turn" disabled={!sim}
            aria-valuemin={-180} aria-valuemax={180} aria-valuenow={facing} aria-valuetext={facing + ' degrees from north'}
            style={{ left: (listener.x - yard.x) / yard.w * 100 + '%', top: (listener.z - yard.z) / yard.h * 100 + '%', '--turn': facing + 'deg' }}
            onPointerDown={event => { if (!event.button) event.currentTarget.setPointerCapture(event.pointerId) }}
            onPointerMove={event => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
              const to = spotAt(event)
              setFacing(Math.round(Math.atan2(to.x - listener.x, listener.z - to.z) * 180 / Math.PI))
            }}
            onKeyDown={event => {
              const way = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[event.key]
              if (!way) return
              event.preventDefault()
              setFacing((facing + way + 540) % 360 - 180)
            }} />
          <button {...handle('source')}><Crosshair aria-hidden="true" /><span>Shooter</span></button>
        </div>
      </div>
      <p class="ss-slow">Rings are slowed to show position. The sound is instant.</p>
      <div class="ss-fire">
        <button type="button" class="ss-shoot" disabled={!sim} onClick={() => void fire()}>Fire</button>
        <button type="button" class="ss-icon" disabled={!sim} aria-label="Repeat" title="Repeat" aria-pressed={repeat} onClick={() => setRepeat(!repeat)}><Repeat /></button>
        <select aria-label="Sound" value={emitterId} onChange={event => setEmitterId(event.currentTarget.value)}>
          {emitters.map(e => <option key={e.id} value={e.id}>{e.label}, {e.radius} m</option>)}
        </select>
      </div>
      <dl class={clear ? '' : 'ss-walled'}>
        <div><dt>Pan</dt><dd>{Math.abs(placement.pan) < 0.005 ? 'Centre' : Math.round(Math.abs(placement.pan) * 100) + '% ' + (placement.pan < 0 ? 'left' : 'right')}</dd>
          <small>{direction(placement.bearing)}</small></div>
        <div><dt>Distance</dt><dd>{placement.distance.toFixed(1)} m</dd><small>{placement.audible ? gainDb(placement.falloff) : 'out of range'}</small></div>
        <div><dt>Line of sight</dt><dd>{clear ? 'Clear' : 'Wall'}</dd>
          <small>{clear ? 'no filter' : gainDb(OCCLUDED_GAIN) + ', ' + OCCLUDED_HZ + ' Hz cut'}</small></div>
      </dl>
      <div class="ss-plot">
        <p><span class="ss-dry">At the muzzle</span><span class={shot && !shot.at.clear ? 'ss-wet ss-blocked' : 'ss-wet'}>At your ears</span>
          <output>{measured === undefined ? '' : signed(measured, 1) + ' dB measured'}</output></p>
        <canvas ref={plot} role="img" aria-label="Measured spectrum of the last shot at the muzzle and at your ears" />
      </div>
      <p class="ss-note" role="status">{demoNotice || 'Drag the shooter, let go to fire. Teal ground has a clear line to you. Each weapon uses its own shot with the match’s distance and wall filtering.'}</p>
    </section>
  </main>
}
