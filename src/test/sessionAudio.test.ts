import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GameView } from '../game/layout'
import { layout } from '../game/layout'
import { Session } from '../game/session'
import type { LocalSim } from '../game/sim'
import { defaultSettings } from '../game/settings'

const mock = vi.hoisted(() => ({
  audio: { frame: vi.fn(), reset: vi.fn(), dispose: vi.fn(), resume: vi.fn(), ui: vi.fn() },
  hooks: undefined as undefined | { becomeClient(slot: number, seed: number): void; applySnapshot(bytes: Uint8Array): boolean },
  frames: [] as FrameRequestCallback[],
}))
vi.mock('../audio/sfx', () => ({ Sfx: class { constructor() { return mock.audio } } }))
vi.mock('../net/room', () => ({ Room: class {
  active = false
  constructor(hooks: typeof mock.hooks) { mock.hooks = hooks }
  dispose() {}
} }))
vi.mock('../game/input', () => ({
  decodeAngles: () => ({ yaw: 0, pitch: 0 }), lockPointer: async () => {},
  Input: class {
    aim = { yaw: 0, pitch: 0 }; mouseSway = { x: 0, y: 0 }; inspecting = false; locked = false
    setWeapon() {} setAim() {} dispose() {}
  },
}))
vi.mock('../game/reel', () => ({ ReelRecorder: class { clear() {} push() {} } }))

const sessions: Session[] = []
beforeEach(() => {
  vi.clearAllMocks()
  mock.frames.length = 0
  mock.hooks = undefined
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('document', { addEventListener: vi.fn() })
  vi.stubGlobal('Worker', class { postMessage() {} terminate() {} })
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => mock.frames.push(frame))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
  vi.unstubAllGlobals()
})

function fixture() {
  const predictions = new Float32Array([1, 3, 10, 1, -20])
  const game = { set_solo: () => true, set_slot: () => true, content_hash: () => 'fixture',
    fast_forward: () => false, apply_snapshot: () => true, free: vi.fn(),
    take_predicted_shots: vi.fn(() => predictions) }
  const view = { header: { localSlot: 0, roundNo: 1, phase: layout.phase.live, epoch: 0, tick: 100 },
    view: { spectateSlot: layout.none, eyeHeight: 1.6 }, local: { position: [0, 0, 0] },
    players: [{ slot: 0, flags: layout.playerFlags.alive, hp: 100, weaponId: 3, position: [0, 0, 0], yaw: 0, pitch: 0 }],
  } as unknown as GameView
  const sim = { game, readView: () => view, reset: vi.fn(() => game) } as unknown as LocalSim
  const draw = vi.fn()
  const session = new Session(sim, 1, {} as HTMLCanvasElement, { ...defaultSettings }, 'webgl2', draw,
    vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn())
  sessions.push(session)
  ;(session as unknown as { started: boolean }).started = true
  const frame = () => mock.frames.at(-1)!(performance.now())
  return { game, predictions, draw, session, frame }
}

it('drains network predictions once and feeds the same buffer to sound and drawing', () => {
  const f = fixture()
  mock.hooks!.becomeClient(0, 7)
  expect(mock.hooks!.applySnapshot(new Uint8Array())).toBe(true)
  f.frame()
  expect(f.game.take_predicted_shots).toHaveBeenCalledOnce()
  expect(mock.audio.frame).toHaveBeenCalledOnce()
  expect(mock.audio.frame.mock.calls[0][6]).toBe(f.predictions)
  expect(f.draw.mock.calls[0][6]).toBe(f.predictions)
})

it('uses one shared empty prediction buffer for host play without draining the game', () => {
  const f = fixture()
  f.frame()
  expect(f.game.take_predicted_shots).not.toHaveBeenCalled()
  const audio = mock.audio.frame.mock.calls[0][6]
  expect(audio).toHaveLength(0)
  expect(f.draw.mock.calls[0][6]).toBe(audio)
})

it('resets old sound and predictions on reconnect and waits for the new snapshot', () => {
  const f = fixture()
  mock.hooks!.becomeClient(0, 7)
  expect(mock.audio.reset).toHaveBeenCalledOnce()
  f.frame()
  expect(f.game.take_predicted_shots).not.toHaveBeenCalled()
  expect(mock.audio.frame).not.toHaveBeenCalled()
  expect(f.draw).not.toHaveBeenCalled()
  mock.hooks!.applySnapshot(new Uint8Array())
  f.frame()
  expect(f.game.take_predicted_shots).toHaveBeenCalledOnce()
  mock.hooks!.becomeClient(0, 8)
  expect(mock.audio.reset).toHaveBeenCalledTimes(2)
})
