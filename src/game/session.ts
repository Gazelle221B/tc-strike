import { Input, lockPointer } from './input'
import { decodeEvents, layout } from './layout'
import type { GameEvent, GameView } from './layout'
import type { Settings } from './settings'
import { params } from './sim'
import type { LocalSim } from './sim'
import type { Backend } from '../render/renderer'

declare global {
  interface Window {
    __tcStrike?: { tick: number; backend: Backend; phase: string }
  }
}

const localSlot = 0
const tickMs = 1000 / params.tickRate
const maxSteps = 4
const phaseNames = Object.keys(layout.phase)

type Draw = (view: GameView, aim: Input['aim'], events: GameEvent[], now: number) => void

export class Session {
  private readonly input: Input
  private readonly worker: Worker
  private readonly packet = new Uint8Array(4 + layout.input.size)
  private readonly cmd = this.packet.subarray(4)
  private readonly events: GameEvent[] = []
  private time = performance.now()
  private accumulated = 0
  private animation = 0
  private tick = 0
  private seq = 0

  constructor(private readonly sim: LocalSim, canvas: HTMLCanvasElement, settings: Settings,
    backend: Backend, draw: Draw, onLock: (locked: boolean) => void, onFatal: (error: unknown) => void) {
    const game = sim.game
    const difficulty = ['easy', 'normal', 'hard'].indexOf(settings.botDifficulty)
    if (!game.set_solo(true) || !game.set_slot(localSlot, layout.team.atk, 1, difficulty) ||
        ![1, 2, 3].every((slot) => game.set_slot(slot, layout.team.def, 2, difficulty))) {
      throw new Error('Failed to create the local practice roster')
    }
    game.command(localSlot, 2, 0)
    this.packet.set([layout.types.input, layout.proto, 1, 0])
    window.__tcStrike = { tick: 0, backend, phase: 'buy' }
    this.input = new Input(canvas, settings, onLock)
    this.worker = new Worker(new URL('./pulse.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = () => {
      try {
        this.pulse(performance.now())
      } catch (error) {
        onFatal(error)
      }
    }
    this.worker.onerror = (error) => onFatal(error.message)
    const frame = (now: number) => {
      try {
        const view = sim.readView(localSlot, this.accumulated / tickMs)
        const local = view.players.find((player) => player.slot === localSlot)
        this.input.scoped = !!(local && local.flags & layout.playerFlags.scoped)
        if (local) this.input.setWeapon(local.weaponId)
        draw(view, this.input.aim, this.events, now)
        this.events.length = 0
        this.animation = requestAnimationFrame(frame)
      } catch (error) {
        onFatal(error)
      }
    }
    this.animation = requestAnimationFrame(frame)
  }

  lock(canvas: HTMLCanvasElement) {
    return lockPointer(canvas)
  }

  private pulse(now: number) {
    this.accumulated = Math.min(this.accumulated + now - this.time, tickMs * maxSteps)
    this.time = now
    const game = this.sim.game
    for (let step = 0; step < maxSteps && this.accumulated >= tickMs; step++) {
      if (this.input.takeAutoBuy() && window.__tcStrike?.phase === 'buy') game.command(localSlot, 3, 0)
      this.input.sample(++this.seq, this.tick, this.cmd)
      game.push_input(localSlot, this.packet)
      game.tick()
      this.tick = (this.tick + 1) >>> 0
      const events = decodeEvents(game.take_events())
      for (const event of events) {
        if (event.kind === layout.eventKind.phaseChange && window.__tcStrike) {
          window.__tcStrike.phase = phaseNames[event.arg]
        }
      }
      this.events.push(...events)
      // Rendering can stop while Worker messages still arrive in a background window.
      if (this.events.length > 256) this.events.splice(0, this.events.length - 256)
      this.accumulated -= tickMs
    }
    if (window.__tcStrike) window.__tcStrike.tick = this.tick
  }

  dispose() {
    this.worker.terminate()
    cancelAnimationFrame(this.animation)
    this.input.dispose()
    this.sim.game.free()
    delete window.__tcStrike
  }
}
