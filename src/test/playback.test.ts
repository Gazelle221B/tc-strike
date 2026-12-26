import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Sfx } from '../audio/sfx'
import { layout } from '../game/layout'
import type { GameEvent, Vec3 } from '../game/layout'
import { Operations } from '../game/operations'
import { initSync } from '../game/pkg/cs_core.js'
import { Playback } from '../game/playback'
import { parseReel, ReelRecorder } from '../game/reel'
import { defaultSettings } from '../game/settings'
import { LocalSim, mapData, params } from '../game/sim'
import type { FieldVisual } from '../render/field'
import type { GameRenderer } from '../render/renderer'

vi.mock('../audio/sfx')
initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })

const k = layout.eventKind
const draw = vi.fn<GameRenderer['draw']>()
const resetScene = vi.fn()
let sim: LocalSim
let playback: Playback

beforeEach(async () => {
  vi.clearAllMocks()
  sim = await LocalSim.create(123)
  for (let i = 0; i < 5; i++) expect(sim.game.set_slot(i, i < 2 ? 0 : 1, 1, 1)).toBe(true)
  playback = new Playback({ draw, resetScene } as unknown as GameRenderer, defaultSettings)
})

afterEach(() => {
  playback.dispose()
  sim.game.free()
})

function recording() {
  const recorder = new ReelRecorder()
  const view = sim.readView(0, 1)
  view.header.phase = layout.phase.live
  const push = (tick: number, events: GameEvent[] = [], flags = 1) => {
    Object.assign(view.header, { tick, flags })
    recorder.push(view, events)
  }
  const finish = () => {
    const reel = parseReel(recorder.finish())
    const ms = (tick: number) => (tick - reel.frames[0].view.header.tick) * 1000 / params.tickRate
    const play = (tick: number, previous = tick, slot = 0) => {
      playback.draw({ reel, ms: ms(tick), previousMs: ms(previous), slot })
      return draw.mock.lastCall!
    }
    return { reel, play }
  }
  return { push, finish }
}

function event(kind: number, tickLo: number, slotA = 0, slotB: number = layout.none): GameEvent {
  return { kind, tickLo, slotA, slotB, position: [1, 2, 3], arg: 0 }
}

it('uses the recorded ports for both sound and rendering, independently of the live WASM world', () => {
  const { push, finish } = recording()
  push(0, [], 5) // First shutter cracked.
  push(5, [], 9) // First open.
  push(10, [], 41) // Both open.
  const { play } = finish()
  const state = sim.game.state_hash()
  const soundLos = vi.mocked(Sfx).mock.calls[0][1]
  const rays = mapData.shutters!.map(({ min, max }): [Vec3, Vec3] => {
    const x = (min[0] + max[0]) / 2, y = (min[1] + max[1]) / 2
    return [[x, y, min[2] - .1], [x, y, max[2] + .1]]
  })
  for (const [tick, previous, expected] of [
    [0, -1, [false, false]], [4, 0, [false, false]], [5, 4, [true, false]],
    [10, 5, [true, true]], [0, 0, [false, false]],
  ] as const) {
    const graphicsLos = play(tick, previous)[5]
    expect(rays.map(ray => graphicsLos(...ray))).toEqual(expected)
    expect(rays.map(ray => soundLos(...ray))).toEqual(expected)
    expect(rays.map(([a, b]) => sim.game.los(...a, ...b))).toEqual([false, false])
  }
  expect(sim.game.state_hash()).toBe(state)
})

it('redraws the correct fields after each seek without duplicating operations or playing a backlog', () => {
  const { push, finish } = recording()
  push(1, [event(k.anchor, 1)])
  push(1872, [event(k.veil, 1872)])
  push(2000, [event(k.shot, 2000)])
  push(2010, [event(k.disarm, 2010), event(k.shot, 2010)])
  push(2020, [event(k.footstep, 2020)])
  push(3280)
  const { reel, play } = finish()
  const original = JSON.stringify(reel)
  for (const [tick, previous, kinds, visible] of [
    [2000, -1, [k.anchor, k.veil], ['anchor', 'veil']],
    [2020, 2020, [k.anchor, k.veil, k.disarm], ['veil']],
    [3280, 3280, [k.anchor, k.veil, k.disarm], []],
    [2000, 3280, [k.anchor, k.veil], ['anchor', 'veil']],
  ] as const) {
    const [view, , events] = play(tick, previous)
    expect(view.header.tick).toBe(tick)
    expect(events.map(e => e.kind)).toEqual(kinds)
    const fields: FieldVisual[] = []
    const intel = new Operations().read(view, events, 'red', fields)
    expect(intel.spent).toEqual({ veil: true, anchor: true })
    expect(fields.map(f => f.kind)).toEqual(visible)
    events[0].position[0] = 99
  }
  expect(draw).toHaveBeenCalledTimes(4)
  expect(resetScene).toHaveBeenCalledTimes(4)
  expect(Sfx.prototype.reset).toHaveBeenCalledTimes(4)
  expect(Sfx.prototype.frame).not.toHaveBeenCalled()
  play(2020, 2020)
  play(2021, 2020)
  expect(vi.mocked(Sfx.prototype.frame).mock.lastCall![1]).toEqual([])
  expect(JSON.stringify(reel)).toBe(original)
})

it('counts unique confirmed opponents for the current POV and clears the chain on a cut or seek', () => {
  const { push, finish } = recording()
  push(0)
  push(5, [event(k.kill, 5, 0, 2)])
  push(10, [event(k.kill, 5, 0, 2), event(k.kill, 10, 0, 1), event(k.hitHead, 10, 0, 3)])
  push(15, [event(k.kill, 15, 0, 3)])
  push(20, [event(k.kill, 20, 1, 4)])
  const { play } = finish()
  play(0)
  play(5, 0)
  play(10, 5)
  play(15, 10)
  play(10)
  play(15, 10)
  play(15, 15, 1)
  play(20, 15, 1)
  expect(vi.mocked(Sfx.prototype.frame).mock.calls.map(args => [args[0].header.localSlot, args[4]]))
    .toEqual([[0, 1], [0, 1], [0, 2], [0, 1], [1, 1]])
})
