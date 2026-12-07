import { useEffect, useRef, useState } from 'preact/hooks'
import { layout } from './game/layout'
import type { GameView } from './game/layout'
import { Session } from './game/session'
import { loadSettings } from './game/settings'
import { LocalSim } from './game/sim'
import { effectiveFov, GameRenderer, GpuError } from './render/renderer'
import type { Backend } from './render/renderer'
import { Hud } from './ui/Hud'
import type { Hit } from './ui/Hud'
import { GpuMenu, StartMenu, StatusMenu } from './ui/Menus'

type Screen =
  | { kind: 'boot' }
  | { kind: 'gpuError'; error: GpuError }
  | { kind: 'fatal'; message: string; gpuLost?: boolean }
  | { kind: 'ready' | 'playing' | 'paused'; backend: Backend }

export function App() {
  const [attempt, setAttempt] = useState({ id: 0, forceWebGL: false })
  const restart = (forceWebGL: boolean) => setAttempt((old) => ({ id: old.id + 1, forceWebGL }))
  return <Runtime key={attempt.id} forceWebGL={attempt.forceWebGL} restart={restart} />
}

function Runtime({ forceWebGL, restart }: { forceWebGL: boolean; restart: (forced: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const session = useRef<Session>(null)
  const [settings] = useState(loadSettings)
  const [screen, setScreen] = useState<Screen>({ kind: 'boot' })
  const [hud, setHud] = useState<{ view: GameView; hit?: Hit; fov: number }>()
  const [locking, setLocking] = useState(false)
  const [pointerError, setPointerError] = useState('')
  const played = useRef(false)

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
      try {
        session.current = new Session(sim, surface, settings, graphics.backend, (view, aim, events, now) => {
          graphics.draw(view, aim, events, now)
          const kinds = layout.eventKind
          for (const event of events) {
            if (event.slotA !== view.header.localSlot) continue
            if (event.kind === kinds.hitBody) hit = 'body'
            else if (event.kind === kinds.hitHead) hit = 'head'
            else if (event.kind === kinds.kill) hit = event.arg & 0x80 ? 'headKill' : 'kill'
            else continue
            hitUntil = now + 120
          }
          setHud({ view, hit: now < hitUntil ? hit : undefined, fov: effectiveFov(view, settings) })
        }, (locked) => {
          if (locked) {
            played.current = true
            setPointerError('')
          }
          setScreen({ kind: locked ? 'playing' : played.current ? 'paused' : 'ready', backend: graphics.backend })
        }, fatal)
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
  }, [forceWebGL, settings])

  const start = async () => {
    if (!canvas.current || !session.current) return
    setLocking(true)
    setPointerError('')
    try {
      await session.current.lock(canvas.current)
    } catch {
      setPointerError('マウスをロックできませんでした。もう一度クリックしてください。')
    } finally {
      setLocking(false)
    }
  }

  return (
    <main class="game">
      <canvas class="game-canvas" ref={canvas} aria-label="Mist Yard" />
      {screen.kind === 'playing' && hud && <Hud {...hud} backend={screen.backend} settings={settings} />}
      {screen.kind === 'boot' && <StatusMenu title="起動中…" />}
      {screen.kind === 'gpuError' && <GpuMenu error={screen.error} forced={forceWebGL}
        retry={() => restart(forceWebGL)} compatibility={() => restart(true)} />}
      {screen.kind === 'fatal' && <StatusMenu title={screen.gpuLost ? 'GPU デバイスが失われました' : 'ゲームを続行できません'}
        detail={screen.message} reload />}
      {(screen.kind === 'ready' || screen.kind === 'paused') &&
        <StartMenu start={start} paused={screen.kind === 'paused'} pending={locking} error={pointerError} />}
    </main>
  )
}
