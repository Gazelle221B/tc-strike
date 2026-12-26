import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { toggleFullscreen } from './game/fullscreen'
import { layout } from './game/layout'
import type { GameView, Vec3 } from './game/layout'
import { practiceSeed, Session } from './game/session'
import type { Aim, Echo, Panel } from './game/session'
import { loadSettings, sanitizeSettings, saveSettings } from './game/settings'
import type { Settings } from './game/settings'
import { LocalSim, params } from './game/sim'
import { initialRoom } from './net/room'
import { effectiveFov, GameRenderer, GpuError } from './render/renderer'
import type { Backend } from './render/renderer'
import { Hud, playerName } from './ui/Hud'
import type { Hit, HudFrame, Kill } from './ui/Hud'
import { BuyMenu, GpuMenu, Scoreboard, SettingsMenu, StatusMenu } from './ui/Menus'
import { Lobby } from './ui/Lobby'
import { entryFor, inviteCode, replaceEntry } from './ui/entry'
import type { Destination } from './ui/entry'
import { Kit } from './ui/Kit'
import { Results } from './ui/Results'
import { Wordmark } from './ui/Brand'
import { summarizeMatch } from './game/ledger'
import type { MatchSummary } from './game/ledger'
import type { Reel } from './game/reel'
import { Playback } from './game/playback'
import type { PlaybackFrame } from './game/playback'
import { Score } from './audio/score'
import { SoundStage } from './ui/SoundStage'
import { Showmatch } from './ui/Showmatch'
import { Benchmark } from './ui/Benchmark'
import { NetworkLab } from './ui/NetworkLab'
import { Armory } from './ui/Armory'
import { Range } from './ui/Range'
import { FrameMeter } from './lab/timing'

type Screen =
  | { kind: 'boot' }
  | { kind: 'gpuError'; error: GpuError }
  | { kind: 'fatal'; message: string; gpuLost?: boolean }
  | { kind: 'ready' | 'playing' | 'paused'; backend: Backend }

const { eventKind: kinds, phase, playerFlags: flags } = layout
const panels: Destination[] = ['home', 'guide', 'squad', 'credits', 'lab']
const external: Destination[] = ['showmatch', 'graphics', 'network', 'compute', 'range', 'results', 'sound', 'armory']

export function App() {
  const [attempt, setAttempt] = useState({ id: 0, forceWebGL: new URLSearchParams(location.search).get('renderer') === 'webgl2' })
  const restart = useCallback((forceWebGL: boolean) => setAttempt(old => ({ id: old.id + 1, forceWebGL })), [])
  return <Runtime key={attempt.id} forceWebGL={attempt.forceWebGL} restart={restart} />
}

function Runtime({ forceWebGL, restart }: { forceWebGL: boolean; restart: (forced: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const session = useRef<Session>(null)
  const renderRef = useRef<GameRenderer>(null)
  const recording = useRef<Playback>(null)
  const [settings] = useState(loadSettings)
  const [score] = useState(() => new Score(settings))
  const [perf] = useState(() => new FrameMeter())
  const [revision, refreshSettings] = useState(0)
  const [screen, setScreen] = useState<Screen>({ kind: 'boot' })
  const [entry] = useState(() => entryFor(location.hash))
  const [invite, setInvite] = useState(() => inviteCode())
  const [page, setPage] = useState<Destination>(entry.page)
  const [preview, setPreview] = useState(entry.preview)
  const [hud, setHud] = useState<HudFrame>()
  const [room, setRoom] = useState(initialRoom)
  const latestRoom = useRef(initialRoom)
  const [locking, setLocking] = useState(false)
  const [pointerError, setPointerError] = useState('')
  const [panel, setPanel] = useState<Panel>('none')
  const [scoreboard, setScoreboard] = useState(false)
  const [buyStatus, setBuyStatus] = useState('')
  const [music, setMusic] = useState(false)
  const mutedByPlayer = useRef(false)
  const musicOn = music || (page === 'showmatch' && !mutedByPlayer.current)
  const returnTo = useRef<Destination>('home')
  const [match, setMatch] = useState<{ summary: MatchSummary; reel?: Reel }>()
  const played = useRef(false)
  const shot = import.meta.env.MODE === 'shots' ? new URLSearchParams(location.search).get('shot') : null

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.code !== settings.keys.fullscreen) return
      event.preventDefault()
      if (event.repeat) return
      void toggleFullscreen().catch(() => {})
    }
    const visibility = () => score.setVisible(!document.hidden)
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('visibilitychange', visibility)
      score.dispose()
    }
  }, [settings, score])

  const inGame = screen.kind === 'playing' || screen.kind === 'paused'
  const shopping = panel === 'buy' && (inGame || screen.kind === 'ready')
  const captured = import.meta.env.MODE === 'shots' && shot && shot !== 'buy' && screen.kind === 'ready'
  const idle = screen.kind === 'ready' && !captured && !shopping
  useEffect(() => {
    const track = page === 'showmatch' ? 'breakwater' : panels.includes(page) || page === 'armory' || page === 'settings' ? 'undertow' : undefined
    score.select(idle ? track : undefined, !musicOn)
  }, [score, page, idle, musicOn, revision])

  useEffect(() => {
    const surface = canvas.current
    if (!surface) return
    let stopped = false
    const clean = () => {
      recording.current?.dispose()
      recording.current = null
      session.current?.dispose()
      session.current = null
      renderRef.current?.dispose()
      renderRef.current = null
    }
    const fatal = (error: unknown, gpuLost = false) => {
      if (stopped) return
      stopped = true
      clean()
      setScreen({ kind: 'fatal', message: error instanceof Error ? error.message : String(error), gpuLost })
    }
    const boot = async () => {
      const graphics = await GameRenderer.create(surface, settings, forceWebGL, message => fatal(message, true))
      if (stopped) { graphics.dispose(); return }
      renderRef.current = graphics
      const seed = practiceSeed()
      const sim = await LocalSim.create(seed)
      if (stopped) { sim.game.free(); return }
      let hit: Hit | undefined
      let hitUntil = -Infinity
      let hitAt = -Infinity
      let damage: HudFrame['damage']
      let beepAt = -Infinity
      let blastAt = -Infinity
      let roundAt = -Infinity
      const kills: Kill[] = []
      let drawnGame = sim.game
      try {
        session.current = new Session(sim, seed, surface, settings, graphics.backend, (view, aim, events, echoes, hint, now, predictedShots, chain) => {
          if (shot && shot !== 'buy') {
            const frame = captureView(shot, view, aim, now)
            view = frame.view
            aim = frame.aim
            echoes = frame.echoes
          }
          if (drawnGame !== sim.game) {
            drawnGame = sim.game
            graphics.resetScene()
            kills.length = 0
            hitUntil = blastAt = beepAt = roundAt = -Infinity
            damage = undefined
          }
          graphics.draw(view, aim, events, echoes, now, (from, to) => drawnGame.los(...from, ...to), predictedShots)
          const own = view.header.localSlot
          // Keep high-frequency cursor movement and recoil on the rendering path.
          if (settings.performanceHud) perf.frame(now)
          if (import.meta.env.MODE === 'shots' && shot) surface.dataset.shot = shot
          for (const event of events) {
            if (event.kind === kinds.bombBeep || event.kind === kinds.planted) beepAt = now
            if (event.kind === kinds.exploded) blastAt = now
            if (event.kind === kinds.phaseChange && event.arg === phase.live) roundAt = now
            if (event.kind === kinds.phaseChange && event.arg === phase.buy) {
              kills.length = 0
              damage = undefined
              hit = undefined
              hitUntil = -Infinity
            }
            if ((event.kind === kinds.hitBody || event.kind === kinds.hitHead) && event.slotB === own) {
              damage = { at: now, position: event.source ?? event.position }
            }
            if (event.kind === kinds.kill) {
              const def = (slot: number) => Boolean((view.players.find((p) => p.slot === slot)?.flags ?? 0) & flags.def)
              kills.unshift({ at: now, killer: event.slotA, victim: event.slotB, weapon: event.arg & 0x7f,
                head: Boolean(event.arg & 0x80), team: def(event.slotA), victimTeam: def(event.slotB) })
              if (kills.length > 5) kills.pop()
            }
            if (event.slotA !== own) continue
            if (event.kind === kinds.purchase) setBuyStatus((event.arg === 10 ? 'Armor' : params.weapons[event.arg]?.name) + ' purchased')
            if (event.kind === kinds.buyDenied) setBuyStatus(event.arg === 3 ? 'Armor is full' : 'Purchase unavailable')
            const confirmed = event.kind === kinds.hitBody ? 'body' : event.kind === kinds.hitHead ? 'head' :
              event.kind === kinds.kill ? (event.arg & 0x80 ? 'headKill' : 'kill') : undefined
            const kill = confirmed === 'kill' || confirmed === 'headKill'
            const showingKill = now < hitUntil && (hit === 'kill' || hit === 'headKill')
            if (confirmed && (kill || !showingKill)) {
              hit = confirmed
              hitAt = now
              hitUntil = now + (kill ? 350 : 120)
            }
          }
          while (kills.length && now - kills[kills.length - 1].at > 6500) kills.pop()
          setHud({ view, aim, echoes, hint, damage, chain, kills: [...kills], beepAt, blastAt, roundAt, now,
            hit: now < hitUntil ? hit : undefined, hitAt, fov: effectiveFov(view, settings) })
        }, (locked) => {
          if (locked) {
            played.current = true
            setPointerError('')
            setPage('home')
            perf.reset()
          }
          setScreen({ kind: locked ? 'playing' : played.current ? 'paused' : 'ready', backend: graphics.backend })
        }, (next) => {
          setPanel(next)
          if (next === 'buy') setBuyStatus('')
        }, setScoreboard, fatal, info => {
          latestRoom.current = info
          setRoom(info)
        }, (view, reel, seed, continued) => {
          const summary = summarizeMatch(view, {
            seed, contentHash: sim.game.content_hash(), nameOf: slot => playerName(slot, settings, latestRoom.current),
          })
          setMatch({ summary, reel })
          if (!continued) {
            played.current = false
            setPage('results')
            setScreen({ kind: 'ready', backend: graphics.backend })
          }
        })
      } catch (error) {
        sim.game.free()
        throw error
      }
      if (external.includes(entry.page)) session.current.suspend(true)
      setScreen({ kind: 'ready', backend: graphics.backend })
    }
    void boot().catch((error: unknown) => {
      if (stopped) return
      if (error instanceof GpuError) {
        if (!forceWebGL) restart(true)
        else setScreen({ kind: 'gpuError', error })
      } else fatal(error)
    })
    return () => {
      stopped = true
      clean()
    }
  }, [forceWebGL, settings, shot, restart, perf, entry])

  const start = useCallback(async () => {
    if (!session.current) return
    setLocking(true)
    setPointerError('')
    try {
      await session.current.lock()
    } catch {
      setPointerError('Click again to capture your mouse. Matches require a keyboard, mouse and pointer lock.')
    } finally {
      setLocking(false)
    }
  }, [])

  const update = useCallback((patch: Partial<Settings>) => {
    Object.assign(settings, sanitizeSettings({ ...settings, ...patch }))
    try { saveSettings(settings) } catch { /* Storage may be disabled. */ }
    session.current?.refreshView()
    if (patch.botDifficulty !== undefined) session.current?.updateSettings()
    refreshSettings(value => value + 1)
  }, [settings])
  const go = useCallback((next: Destination) => {
    if (next === 'showmatch' && !mutedByPlayer.current) {
      score.activate()
    }
    session.current?.suspend(external.includes(next))
    renderRef.current?.resetScene()
    setPointerError('')
    setPreview(undefined)
    replaceEntry(next)
    setInvite(inviteCode())
    setPage(next)
  }, [score])
  // A second link can open in the existing lobby. Never interrupt a live room or a drill.
  useLayoutEffect(() => {
    if (!idle || !panels.includes(page) || (room.status !== 'offline' && room.status !== 'error')) return
    const follow = () => {
      const target = entryFor(location.hash)
      // Commit the invite and destination in the same handler. Navigating from the
      // home panel can otherwise unmount a second listener before it reads the hash.
      setInvite(inviteCode())
      if (room.status === 'error') session.current?.leave()
      setPointerError('')
      session.current?.suspend(external.includes(target.page))
      renderRef.current?.resetScene()
      setPreview(target.preview)
      setPage(target.page)
    }
    window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [page, idle, room.status])
  const join = (code: string) => session.current?.join(code)
  const lobby = () => {
    played.current = false
    session.current?.toLobby()
    go('home')
    if (renderRef.current) setScreen({ kind: 'ready', backend: renderRef.current.backend })
  }
  const replay = useCallback((frame: PlaybackFrame | null) => {
    if (!frame) {
      recording.current?.dispose()
      recording.current = null
    } else if (renderRef.current) {
      recording.current ??= new Playback(renderRef.current, settings)
      recording.current.draw(frame)
    }
  }, [settings])
  const graphics = renderRef.current
  const toggleMusic = () => {
    if (!musicOn) score.activate()
    mutedByPlayer.current = musicOn
    setMusic(!musicOn)
  }
  const toLab = () => go('lab')

  return (
    <main class="game" onClickCapture={event => {
      if (musicOn && idle && (event.target as HTMLElement).closest('button')) score.click()
    }}>
      <canvas class="game-canvas" ref={canvas} aria-label="Mist Yard" />
      {(inGame || captured || shopping) && hud && graphics && <>
        <Hud {...hud} backend={graphics.backend} settings={settings} room={room} />
        <Kit graphics={graphics} view={hud.view} settings={settings} />
        {settings.performanceHud && <aside class="ep-stats"><b>{perf.fps.toFixed(0)} FPS</b> · {graphics.backend.toUpperCase()}<br />
          {perf.p95.toFixed(1)} ms p95 · {graphics.stats.drawCalls} draws<br />{graphics.stats.width} × {graphics.stats.height} · {params.tickRate} Hz</aside>}
      </>}
      {screen.kind === 'boot' && <section class="tc-boot" role="status"><Wordmark /><span class="tc-edition"><i class="tc-bars" />Loading Mist Yard</span></section>}
      {screen.kind === 'gpuError' && <GpuMenu error={screen.error} forced={forceWebGL}
        retry={() => restart(forceWebGL)} compatibility={() => restart(true)} />}
      {screen.kind === 'fatal' && <StatusMenu title={screen.gpuLost ? 'Graphics device lost' : 'The match was interrupted'}
        detail={screen.message} reload />}
      {idle && graphics && panels.includes(page) && <Lobby invite={invite} backend={graphics.backend} room={room} pending={locking}
        start={start} error={pointerError} canBuy={hud?.view.header.phase === phase.buy} openBuy={() => session.current?.openBuy()}
        host={() => session.current?.host()} leave={() => session.current?.leave()} join={join} go={next => {
          if (next === 'settings') returnTo.current = page
          go(next)
        }} page={page}
        settings={settings} update={update} music={music} toggleMusic={toggleMusic} />}
      {shopping && hud && <BuyMenu view={hud.view} settings={settings} close={() => session.current?.closeBuy()} status={buyStatus}
        locked={screen.kind === 'playing'} buy={item => session.current?.buy(item)} autoBuy={() => session.current?.autoBuy()} />}
      {(inGame && panel === 'settings' || idle && page === 'settings') && <SettingsMenu settings={settings} update={update}
        resume={idle ? () => go(returnTo.current) : start} idle={!!idle} onLobby={lobby} error={pointerError} room={room} join={join} />}
      {inGame && scoreboard && hud && <Scoreboard view={hud.view} settings={settings} room={room} />}
      {idle && page === 'results' && session.current && <Results match={match} contentHash={session.current.contentHash}
        onLobby={lobby} onRematch={match ? () => {
          if (match.summary.players.every(p => p.bot)) go('showmatch')
          else { lobby(); void start() }
        } : undefined} onReplay={replay} />}
      {idle && page === 'sound' && <SoundStage settings={settings} onExit={toLab} />}
      {idle && graphics && page === 'showmatch' && <Showmatch graphics={graphics} settings={settings}
        preview={preview} onWatch={() => {
          if (!mutedByPlayer.current) score.activate()
          setPreview(undefined)
        }}
        onExit={() => go('home')} music={musicOn} toggleMusic={toggleMusic}
        onArchive={(summary, reel) => { setMatch({ summary, reel }); go('results') }} />}
      {idle && graphics && (page === 'graphics' || page === 'compute') &&
        <Benchmark key={page} kind={page} graphics={graphics} settings={settings} onExit={toLab} />}
      {idle && page === 'network' && <NetworkLab onExit={toLab} />}
      {idle && graphics && page === 'armory' && <Armory draw={view => graphics.inspect(view)} back={() => go('home')} />}
      {idle && graphics && page === 'range' && <Range settings={settings} graphics={graphics} onExit={() => go('home')} />}
    </main>
  )
}

const gate = { eye: [20.5, 0, 3.25], look: [20.5, 1.55, -5], ally: [24.4, 0, 1.9], enemies: [[20.5, 0, -5.5], [24.9, 0, -6.15]] } satisfies
  { eye: Vec3; look: Vec3; ally: Vec3; enemies: Vec3[] }
const capturePositions = {
  'shutter-closed': gate, 'shutter-cracked': gate, 'shutter-open': gate,
  'a-long': { eye: [24.6, 0, 10], look: [24.6, 1.5, -6], ally: [21.8, 0, 2.8], enemies: [[24.7, 0, -6.2], [24.9, 0, -2.7]] },
  'b-tunnel': { eye: [-20.3, 0, 13.5], look: [-20.8, 1.6, -3], ally: [-19.15, 0, 8.9], enemies: [[-20.2, 0, 0.2], [-21.1, 0, 4.2]] },
  mid: { eye: [2, 0, 7], look: [1.9, 1.4, -8], ally: [2.8, 0, 1.8], enemies: [[1.6, 0, -6.5], [1.8, 0, -9.8]] },
  cover: { eye: [22.1, 1.2, -20.3], look: [21.6, 0.8, -12.7], ally: [16.2, 0, -11], enemies: [[22, 0, -13.9], [24.9, 0, -10.4]] },
  echo: { eye: [22.2, 0, 2.6], look: [21.6, 0.35, -1.5], ally: [24.9, 0, 0.9], enemies: [[21.3, 0, -4.2], [24.9, 0, -6.1]] },
} satisfies Record<string, { eye: Vec3; look: Vec3; ally: Vec3; enemies: Vec3[] }>

function captureView(id: string, view: GameView, aim: Aim, now: number) {
  const echoes: Echo[] = []
  if (!Object.hasOwn(capturePositions, id)) return { view, aim, echoes }
  const { eye, look, ally, enemies } = capturePositions[id as keyof typeof capturePositions]
  const local = view.players.find((p) => p.slot === view.header.localSlot)
  if (!local) return { view, aim, echoes }
  view.header.phase = layout.phase.live
  if (id === 'shutter-cracked') view.header.flags |= 4
  if (id === 'shutter-open') view.header.flags |= 8
  view.header.phaseTicksLeft = 58 * params.tickRate
  view.local.position = eye
  local.position = eye
  view.players[1].position = ally
  view.players[3].position = enemies[0]
  view.players[4].position = enemies[1]
  view.players[3].yaw = view.players[4].yaw = 32_768
  const [x, y, z] = look
  aim.yaw = Math.atan2(eye[0] - x, eye[2] - z)
  aim.pitch = Math.atan2(y - eye[1] - view.view.eyeHeight, Math.hypot(eye[0] - x, eye[2] - z))
  if (id === 'echo') {
    echoes.push({ position: [21.3, 0, -4.2], at: now - 565, enemy: true },
      { position: [22.75, 0, -3.45], at: now - 435, enemy: true },
      { position: [24.9, 0, 0.9], at: now - 305, enemy: false })
    view.view.noiseLevel = 16
  }
  return { view, aim, echoes }
}
