import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { toggleFullscreen } from './game/fullscreen'
import { layout } from './game/layout'
import type { GameView, Vec3 } from './game/layout'
import { Session } from './game/session'
import type { Aim, Echo, Panel } from './game/session'
import { loadSettings, sanitizeSettings, saveSettings } from './game/settings'
import type { Settings } from './game/settings'
import { LocalSim, params } from './game/sim'
import { initialRoom } from './net/room'
import { effectiveFov, GameRenderer, GpuError } from './render/renderer'
import type { Backend } from './render/renderer'
import { Hud } from './ui/Hud'
import type { Hit, HudFrame, Kill } from './ui/Hud'
import { BuyMenu, GpuMenu, Scoreboard, SettingsMenu, StartMenu, StatusMenu } from './ui/Menus'

type Screen =
  | { kind: 'boot' }
  | { kind: 'gpuError'; error: GpuError }
  | { kind: 'fatal'; message: string; gpuLost?: boolean }
  | { kind: 'ready' | 'playing' | 'paused'; backend: Backend }

const { eventKind: kinds, phase, playerFlags: flags } = layout

export function App() {
  const [attempt, setAttempt] = useState({ id: 0, forceWebGL: false })
  const restart = (forceWebGL: boolean) => setAttempt((old) => ({ id: old.id + 1, forceWebGL }))
  return <Runtime key={attempt.id} forceWebGL={attempt.forceWebGL} restart={restart} />
}

function Runtime({ forceWebGL, restart }: { forceWebGL: boolean; restart: (forced: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const session = useRef<Session>(null)
  const [settings] = useState(loadSettings)
  const [, refreshSettings] = useState(0)
  const [screen, setScreen] = useState<Screen>({ kind: 'boot' })
  const [hud, setHud] = useState<HudFrame>()
  const [room, setRoom] = useState(initialRoom)
  const [locking, setLocking] = useState(false)
  const [pointerError, setPointerError] = useState('')
  const [panel, setPanel] = useState<Panel>('none')
  const [scoreboard, setScoreboard] = useState(false)
  const [buyStatus, setBuyStatus] = useState('')
  const played = useRef(false)
  // Read-only fixtures exist only in the separate screenshot build.
  const shot = import.meta.env.MODE === 'shots'
    ? new URLSearchParams(location.search).get('shot')
    : null

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.code !== settings.keys.fullscreen) return
      event.preventDefault()
      if (event.repeat) return
      void toggleFullscreen().catch((error: unknown) => console.error('Fullscreen toggle failed.', error))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [settings])

  useEffect(() => {
    const surface = canvas.current
    if (!surface) return
    let stopped = false
    let renderer: GameRenderer | undefined
    const clean = () => {
      session.current?.dispose()
      session.current = null
      renderer?.dispose()
      renderer = undefined
    }
    const fatal = (error: unknown, gpuLost = false) => {
      if (stopped) return
      stopped = true
      clean()
      setScreen({ kind: 'fatal', message: error instanceof Error ? error.message : String(error), gpuLost })
    }
    const boot = async () => {
      const graphics = await GameRenderer.create(surface, settings, forceWebGL, (message) => fatal(message, true))
      if (stopped) {
        graphics.dispose()
        return
      }
      renderer = graphics
      const sim = await LocalSim.create(0x4d495354)
      if (stopped) {
        sim.game.free()
        return
      }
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
        session.current = new Session(sim, surface, settings, graphics.backend, (view, aim, events, echoes, hint, now, predictedShots) => {
          if (shot && shot !== 'buy') {
            const frame = captureView(shot, view, aim, now)
            view = frame.view
            aim = frame.aim
            echoes = frame.echoes
          }
          if (drawnGame !== sim.game) {
            drawnGame = sim.game
            graphics.resetShots()
          }
          graphics.draw(view, aim, events, echoes, now, (from, to) => drawnGame.los(...from, ...to), predictedShots)
          const own = view.header.localSlot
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
            if (event.kind === kinds.purchase) setBuyStatus((event.arg === 10 ? 'アーマー' : params.weapons[event.arg]?.name) + ' を購入しました')
            if (event.kind === kinds.buyDenied) setBuyStatus(event.arg === 3 ? 'アーマーは満タンです' : '購入できませんでした')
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
          setHud({ view, aim, echoes, hint, damage, kills: [...kills], beepAt, blastAt, roundAt, now,
            hit: now < hitUntil ? hit : undefined, hitAt, fov: effectiveFov(view, settings) })
        }, (locked) => {
          if (locked) {
            played.current = true
            setPointerError('')
          }
          setScreen({ kind: locked ? 'playing' : played.current ? 'paused' : 'ready', backend: graphics.backend })
        }, (next) => {
          setPanel(next)
          if (next === 'buy') setBuyStatus('')
        }, setScoreboard, fatal, setRoom)
      } catch (error) {
        sim.game.free()
        throw error
      }
      setScreen({ kind: 'ready', backend: graphics.backend })
    }
    void boot().catch((error: unknown) => {
      if (stopped) return
      if (error instanceof GpuError) setScreen({ kind: 'gpuError', error })
      else fatal(error)
    })
    return () => {
      stopped = true
      clean()
    }
  }, [forceWebGL, settings, shot])

  const start = async () => {
    if (!session.current) return
    setLocking(true)
    setPointerError('')
    try {
      await session.current.lock()
    } catch {
      setPointerError('マウスをロックできませんでした。もう一度クリックしてください。')
    } finally {
      setLocking(false)
    }
  }

  const update = useCallback((patch: Partial<Settings>) => {
    Object.assign(settings, sanitizeSettings({ ...settings, ...patch }))
    try { saveSettings(settings) } catch { /* Settings still apply for this session. */ }
    if (patch.botDifficulty !== undefined) session.current?.updateSettings()
    refreshSettings((revision) => revision + 1)
  }, [settings])
  const join = (code: string) => session.current?.join(code)
  const inGame = screen.kind === 'playing' || screen.kind === 'paused'
  const shopping = panel === 'buy' && (inGame || screen.kind === 'ready')
  const captured = import.meta.env.MODE === 'shots' && shot && shot !== 'buy' && screen.kind === 'ready'

  return (
    <main class="game">
      <canvas class="game-canvas" ref={canvas} aria-label="Mist Yard" />
      {(inGame || captured || shopping) && hud && <Hud {...hud} backend={screen.backend} settings={settings} room={room} />}
      {screen.kind === 'boot' && <StatusMenu title="起動中…" />}
      {screen.kind === 'gpuError' && <GpuMenu error={screen.error} forced={forceWebGL}
        retry={() => restart(forceWebGL)} compatibility={() => restart(true)} />}
      {screen.kind === 'fatal' && <StatusMenu title={screen.gpuLost ? 'GPU デバイスが失われました' : 'ゲームを続行できません'}
        detail={screen.message} reload />}
      {(screen.kind === 'ready' || screen.kind === 'paused') && !captured && panel === 'none' &&
        <StartMenu start={start} pending={locking} error={pointerError} room={room} join={join}
          openBuy={hud?.view.header.phase === phase.buy ? () => session.current?.openBuy() : undefined} />}
      {shopping && hud && <BuyMenu view={hud.view} settings={settings} close={() => session.current?.closeBuy()} status={buyStatus}
        locked={screen.kind === 'playing'} buy={(item) => session.current?.buy(item)} autoBuy={() => session.current?.autoBuy()} />}
      {inGame && panel === 'settings' && <SettingsMenu settings={settings} update={update} resume={start} error={pointerError} room={room} join={join} />}
      {inGame && scoreboard && hud && <Scoreboard view={hud.view} settings={settings} room={room} />}
    </main>
  )
}

const capturePositions = {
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
