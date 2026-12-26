import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sfx } from '../audio/sfx'
import { bolt, magazine, reloadDelay } from '../game/handling'
import { layout } from '../game/layout'
import type { GameEvent, GameView } from '../game/layout'
import { defaultSettings } from '../game/settings'
import { params } from '../game/sim'
import paramsJson from '../../crates/cs-core/params/default.json?raw'
import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'
import { encodeInput } from '../game/input'
import { decodeEvents, decodeView } from '../game/layout'
import { Game, initSync } from '../game/pkg/cs_core.js'

const { eventKind: kind, playerFlags: flags } = layout
const active: Sfx[] = []
afterEach(() => {
  for (const sfx of active.splice(0)) sfx.dispose()
  vi.unstubAllGlobals()
})

function param(value = 0) {
  const p = { value, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() }
  return p
}
const node = () => ({ connect: vi.fn((next: unknown) => next), disconnect: vi.fn() })
const source = () => ({ ...node(), buffer: undefined as { file?: string; duration: number } | undefined,
  playbackRate: param(1), start: vi.fn(), stop: vi.fn() })
type Source = ReturnType<typeof source>

/** Use the shipped duration so scheduled slices cannot silently overrun a recording. */
function duration(file: string) {
  const bytes = readFileSync(new URL('../../public/media/' + file, import.meta.url))
  for (let at = 12; at < bytes.length; at += 8 + bytes.readUInt32LE(at + 4) + (bytes.readUInt32LE(at + 4) & 1)) {
    if (bytes.toString('ascii', at, at + 4) === 'data') return bytes.readUInt32LE(at + 4) / bytes.readUInt32LE(28)
  }
  throw new Error('Missing WAV data for ' + file)
}

async function fixture() {
  const sources: Source[] = []
  const gains: ({ gain: ReturnType<typeof param> } & ReturnType<typeof node>)[] = []
  const contexts: FakeContext[] = []
  class FakeContext {
    state = 'running'; currentTime = 1; sampleRate = 48_000; destination = node()
    constructor() { contexts.push(this) }
    resume = async () => {}
    close = async () => { this.state = 'closed' }
    createGain = () => { const gain = { ...node(), gain: param(1) }; gains.push(gain); return gain }
    createStereoPanner = () => ({ ...node(), pan: param() })
    createBiquadFilter = () => ({ ...node(), type: '', frequency: param() })
    createDynamicsCompressor = () => ({ ...node(), threshold: param(), ratio: param() })
    createOscillator = () => ({ ...node(), type: '', frequency: param(), start: vi.fn(), stop: vi.fn() })
    createBufferSource = () => { const made = source(); sources.push(made); return made }
    createBuffer = (_: number, length: number, rate: number) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) })
    decodeAudioData = async (bytes: { file: string }) => ({ duration: duration(bytes.file), file: bytes.file })
  }
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('fetch', async (url: string) => ({ ok: true, arrayBuffer: async () => ({ file: url.split('/').at(-1) }) }))
  const sfx = new Sfx({ ...defaultSettings }, () => true, false)
  active.push(sfx)
  await sfx.resume()
  await new Promise(resolve => setTimeout(resolve))
  const ctx = contexts[0]
  const recorded = (file?: string) => sources.filter(source => source.buffer?.file && (!file || source.buffer.file === file))
  const frame = (events: GameEvent[] = [], options: Parameters<typeof scene>[0] = {}, predictions?: Float32Array) => {
    sfx.frame(scene(options), events, [0, 1.6, 0], 0, 1, undefined, predictions)
  }
  return { sfx, ctx, sources, gains, recorded, frame }
}

function scene({ weapon = 3, mag = 5, hp = 100, reloading = false, tick = 100, spectate = layout.none,
  phase = layout.phase.live, roundNo = 1, epoch = 0 }: { weapon?: number; mag?: number; hp?: number; reloading?: boolean; tick?: number;
    spectate?: number; phase?: number; roundNo?: number; epoch?: number } = {}) {
  return {
    header: { tick, localSlot: 0, roundNo, epoch, phase, flags: 0, scoreAtk: 0, scoreDef: 0 },
    view: { spectateSlot: spectate }, local: { magPrimary: mag, magPistol: mag },
    players: Array.from({ length: 6 }, (_, slot) => ({ slot, hp: slot === 0 ? hp : 100,
      weaponId: slot === 0 ? weapon : 3, flags: (slot >= 3 ? flags.def : 0) | (slot === 0 && reloading ? flags.reloading : 0) })),
  } as unknown as GameView
}

const event = (eventKind: number, weapon = 3, slot = 0, tick = 100): GameEvent => ({
  kind: eventKind, slotA: slot, slotB: 3, arg: weapon, tickLo: tick,
  source: [slot === 0 ? 0 : 3, 0, -4], position: [10, 1, -20],
})
const start = (source: Source) => source.start.mock.calls[0] as [number, number, number]
const transient = (source: Source, peak: number) => start(source)[0] + (peak - start(source)[1]) / source.playbackRate.value
const prediction = (...shots: [counter: number, weapon: number][]) => new Float32Array(shots.flatMap(([counter, weapon]) => [counter, weapon, 10, 1, -20]))

describe('predicted network gun audio', () => {
  it('plays real WASM client auto-fire on prediction and never repeats its delayed host reports', async () => {
    const { memory } = initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })
    const configured = JSON.parse(paramsJson)
    configured.economy.startMoney = 8_000
    using host = new Game(JSON.stringify(configured), mapJson, 0x4d495354, 0)
    using client = new Game(JSON.stringify(configured), mapJson, 0x4d495354, 1)
    expect(host.set_slot(0, layout.team.atk, 1, 1)).toBe(true)
    expect(host.set_slot(1, layout.team.def, 1, 1)).toBe(true)
    expect(host.command(0, 1, 3)).toBe(true)
    expect(host.command(0, 2, 0)).toBe(true)
    expect(host.command(1, 2, 0)).toBe(true)
    host.tick()
    host.take_events()
    expect(client.apply_snapshot(host.snapshot(0))).toBe(true)
    const f = await fixture()
    const view = () => {
      client.view(0, 1)
      return decodeView(new DataView(memory.buffer, client.view_ptr(), client.view_len()))
    }
    const yaw = view().players[0].yaw
    const command = new Uint8Array(layout.input.size)
    const delayed: { at: number; events: GameEvent[] }[] = []
    let shots = 0
    for (let seq = 1; seq <= 54; seq++) {
      f.ctx.currentTime = 1 + seq / params.tickRate
      if (seq <= 50) {
        encodeInput({ seq, buttons: layout.buttons.fire, yaw, pitch: 0,
          weaponSel: layout.weaponSelection.none, viewTick: client.view_tick() }, command)
        expect(host.push_input(0, client.local_input(command))).toBe(true)
        client.tick()
        host.tick()
        const events = decodeEvents(host.take_events())
        delayed.push({ at: seq + 4, events })
      }
      const predicted = client.take_predicted_shots()
      const events = delayed.filter(item => item.at === seq).flatMap(item => item.events)
      const state = view()
      const player = state.players.find(player => player.slot === 0)!
      const ear: [number, number, number] = [player.position[0], player.position[1] + state.view.eyeHeight, player.position[2]]
      shots += predicted.length / 5
      f.sfx.frame(state, events, ear, 0, 1, undefined, predicted)
      expect(f.recorded('halcyon.wav')).toHaveLength(shots)
      if (predicted.length) expect(start(f.recorded('halcyon.wav').at(-1)!)[0]).toBe(f.ctx.currentTime)
    }
    expect(shots).toBeGreaterThanOrEqual(4)
  })

  it('plays immediately and suppresses the confirmation report while retaining hits, kills and enemy fire', async () => {
    const f = await fixture()
    f.frame([], {}, prediction([1, 3]))
    expect(f.recorded('halcyon.wav').map(start)).toEqual([[1, 0, .495]])
    f.ctx.currentTime += .12
    const events = [event(kind.shot, 3, 0, 110), event(kind.hitHead, 3, 0, 110), event(kind.kill, 3, 0, 110), event(kind.shot, 3, 3, 110)]
    const original = structuredClone(events)
    f.frame(events)
    expect(f.recorded('halcyon.wav')).toHaveLength(2)
    expect(f.recorded('crystal.wav')).toHaveLength(1)
    expect(f.recorded('surge.wav')).toHaveLength(1)
    expect(events).toEqual(original)
  })

  it('schedules a predicted last-round bolt immediately, including a same-frame confirmation only once', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 4)], { weapon: 4, mag: 0 }, prediction([1, 4]))
    expect(f.recorded('longbow.wav')).toHaveLength(1)
    expect(f.recorded('bolt.wav').map(start)).toEqual([[1 + bolt.sound / 1000, 0, .423]])
  })

  it('ignores repeated counters after a confirmation has consumed the FIFO entry', async () => {
    const f = await fixture()
    f.frame([], {}, prediction([1, 3], [1, 3]))
    f.ctx.currentTime += .1
    f.frame([event(kind.shot)])
    f.ctx.currentTime += .1
    f.frame([], {}, prediction([1, 3]))
    expect(f.recorded('halcyon.wav')).toHaveLength(1)
  })

  it('matches the FIFO once per authoritative tick and does not consume the next shot for a duplicate confirmation', async () => {
    const f = await fixture()
    f.frame([], {}, prediction([1, 3], [2, 3]))
    for (const tick of [101, 101, 102]) {
      f.ctx.currentTime += .05
      f.frame([event(kind.shot, 3, 0, tick)])
    }
    expect(f.recorded('halcyon.wav')).toHaveLength(2)
    f.ctx.currentTime += .05
    f.frame([event(kind.shot, 3, 0, 103)])
    expect(f.recorded('halcyon.wav').map(source => source.playbackRate.value)).toEqual([1, 1.024, .977])
  })

  it('matches each weapon separately when confirmations interleave', async () => {
    const f = await fixture()
    f.frame([], {}, prediction([1, 3], [2, 2]))
    f.ctx.currentTime += .1
    f.frame([event(kind.shot, 2, 0, 101), event(kind.shot, 3, 0, 102)])
    expect(f.recorded('vesper.wav')).toHaveLength(1)
    expect(f.recorded('halcyon.wav')).toHaveLength(1)
  })

  it('lets an unmatched confirmation play after the 500 ms window expires', async () => {
    const f = await fixture()
    f.frame([], {}, prediction([1, 3]))
    f.ctx.currentTime += .5
    f.frame([event(kind.shot)])
    expect(f.recorded('halcyon.wav')).toHaveLength(2)
  })

  for (const reason of ['round', 'epoch', 'buy', 'reset'] as const) {
    it(`clears prediction identity and confirmations on ${reason}`, async () => {
      const f = await fixture()
      f.frame([], {}, prediction([7, 3]))
      if (reason === 'reset') f.sfx.reset()
      else f.frame([], { roundNo: reason === 'round' ? 2 : 1, epoch: reason === 'epoch' ? 1 : 0,
        phase: reason === 'buy' ? layout.phase.buy : layout.phase.live })
      f.frame([], { roundNo: reason === 'round' ? 2 : 1, epoch: reason === 'epoch' ? 1 : 0 }, prediction([7, 3]))
      expect(f.recorded('halcyon.wav')).toHaveLength(2)
    })
  }

  it('does not play a prediction while dead, spectating or outside active play', async () => {
    const f = await fixture()
    for (const options of [{ hp: 0 }, { spectate: 3 }, { phase: layout.phase.buy }, { phase: layout.phase.roundEnd }]) {
      f.frame([], options, prediction([1, 3]))
    }
    expect(f.recorded()).toHaveLength(0)
  })

  it('cancels the predicted bolt on death without replaying it from the later confirmation', async () => {
    const f = await fixture()
    f.frame([], { weapon: 4 }, prediction([1, 4]))
    f.ctx.currentTime += .1
    f.frame([event(kind.shot, 4, 0, 102)], { weapon: 4, hp: 0, spectate: 3 })
    expect(f.recorded('longbow.wav')).toHaveLength(1)
    expect(f.recorded('bolt.wav')).toHaveLength(1)
    expect(f.recorded('bolt.wav')[0].stop).toHaveBeenCalledOnce()
  })

  it('keeps reloadDelay on the predicted firing clock after a delayed host confirmation', async () => {
    const f = await fixture()
    f.frame([], { weapon: 4, mag: 0 }, prediction([1, 4]))
    f.ctx.currentTime += .2
    f.frame([event(kind.shot, 4, 0, 200)], { weapon: 4, mag: 0, tick: 200 })
    f.ctx.currentTime += .05
    f.frame([event(kind.reloadStart, 4, 0, 201)], { weapon: 4, mag: 0, reloading: true, tick: 201 })
    const delay = reloadDelay(4, true, 250) / 1000
    const span = params.weapons[4].reloadSec - delay
    expect(transient(f.recorded('latch.wav')[0], .027)).toBeCloseTo(1.25 + delay + span * magazine.out, 7)
  })

  it('retains authoritative playback for predictions skipped by the frame budget or a suspended context', async () => {
    const f = await fixture()
    f.frame([], {}, prediction([1, 3], [2, 3], [3, 3], [4, 3], [5, 3]))
    expect(f.recorded('halcyon.wav')).toHaveLength(4)
    f.ctx.currentTime += .1
    f.frame([101, 102, 103, 104, 105].map(tick => event(kind.shot, 3, 0, tick)))
    expect(f.recorded('halcyon.wav')).toHaveLength(5)
    f.sfx.reset()
    f.ctx.state = 'suspended'
    f.frame([], {}, prediction([6, 3]))
    f.ctx.state = 'running'
    f.frame([event(kind.shot, 3, 0, 106)])
    expect(f.recorded('halcyon.wav')).toHaveLength(6)
  })
})

describe('gun report scheduling', () => {
  it('keeps each shooter’s variation sequence independent and resets it with the scene', async () => {
    const f = await fixture()
    f.frame([event(kind.shot)])
    f.ctx.currentTime += .1
    f.frame([event(kind.shot, 3, 3, 101), event(kind.shot, 3, 0, 102)])
    f.ctx.currentTime += .1
    f.frame([event(kind.shot, 3, 0, 103)])
    expect(f.recorded('halcyon.wav').map(source => source.playbackRate.value)).toEqual([1, 1.024, 1, .977])
    f.sfx.reset()
    f.frame([event(kind.shot)])
    expect(f.recorded('halcyon.wav').at(-1)?.playbackRate.value).toBe(1)
  })

  it('deduplicates a repeated shooter tick while retaining distinct shots in one frame', async () => {
    const f = await fixture()
    const shot = event(kind.shot, 2)
    f.frame([shot, shot], { weapon: 2 })
    f.ctx.currentTime += .1
    f.frame([shot, event(kind.shot, 2, 0, 101)], { weapon: 2 })
    expect(f.recorded('vesper.wav').map(source => source.playbackRate.value)).toEqual([1, 1.024])
  })

  it('plays the local report first when the frame contains too many simultaneous shooters', async () => {
    const f = await fixture()
    f.frame([1, 2, 3, 4, 5, 0].map(slot => event(kind.shot, 3, slot)))
    expect(f.recorded('halcyon.wav')).toHaveLength(4)
    expect(f.gains[5].gain.value).toBe(1)
    expect(f.gains[7].gain.value).toBeLessThan(1)
    expect(f.recorded('halcyon.wav').every(source => source.playbackRate.value === 1)).toBe(true)
  })

  it('preserves both a local and enemy report for the same weapon and tick', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 3, 3), event(kind.shot)])
    expect(f.recorded('halcyon.wav')).toHaveLength(2)
    expect(f.recorded('halcyon.wav').map(start)).toEqual([[1, 0, .495], [1, 0, .495]])
  })

  it('retains confirmations delayed by the per-frame budget and does not duck the local shot', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 3, 0, 98), event(kind.shot, 3, 0, 99), event(kind.shot), event(kind.hitHead), event(kind.kill)])
    expect(f.recorded('halcyon.wav')).toHaveLength(3)
    expect(f.recorded('crystal.wav')).toHaveLength(1)
    expect(f.recorded('surge.wav')).toHaveLength(0)
    f.ctx.currentTime += .016
    f.frame()
    expect(f.recorded('surge.wav')).toHaveLength(1)
    expect(f.gains[2].gain.setValueAtTime).toHaveBeenCalled()
    expect(f.gains[3].gain.setValueAtTime).not.toHaveBeenCalled()
  })
})

describe('manual reload audio', () => {
  for (const weapon of [1, 2, 3, 4]) {
    it(`aligns both magazine beats for a tactical reload of weapon ${weapon}`, async () => {
      const f = await fixture()
      f.frame([event(kind.reloadStart, weapon)], { weapon, reloading: true })
      const duration = params.weapons[weapon].reloadSec
      const [out, insert] = f.recorded('latch.wav')
      expect(transient(out, .027)).toBeCloseTo(1 + duration * magazine.out, 7)
      expect(transient(insert, .027)).toBeCloseTo(1 + duration * magazine.in, 7)
      expect(f.recorded('bolt.wav')).toHaveLength(0)
    })

    it(`seats the empty magazine before the pull and lock of weapon ${weapon}`, async () => {
      const f = await fixture()
      f.frame([event(kind.reloadStart, weapon)], { weapon, mag: 0, reloading: true })
      const duration = params.weapons[weapon].reloadSec
      const [, insert] = f.recorded('latch.wav')
      expect(transient(insert, .027)).toBeCloseTo(1 + duration * magazine.dryIn, 7)
      const action = f.recorded('bolt.wav')
      if (weapon === 4) {
        expect(action).toHaveLength(1)
        expect(start(action[0])[1]).toBeCloseTo((bolt.feed - bolt.sound) / 1000)
        expect(transient(action[0], .732)).toBeCloseTo(1 + duration * magazine.closed, 7)
      } else {
        expect(action).toHaveLength(2)
        expect(transient(action[0], .306)).toBeCloseTo(1 + duration * magazine.pull, 7)
        expect(transient(action[1], .732)).toBeCloseTo(1 + duration * magazine.closed, 7)
      }
      expect(start(action[0])[0]).toBeGreaterThan(transient(insert, .027))
    })
  }

  it('keeps the opening stroke on the last Longbow round and closes after the new magazine', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 4)], { weapon: 4, mag: 0 })
    const opening = f.recorded('bolt.wav')[0]
    expect(start(opening)).toEqual([1 + bolt.sound / 1000, 0, .423])
    f.ctx.currentTime += 1 / params.tickRate
    f.frame([event(kind.reloadStart, 4, 0, 101)], { weapon: 4, mag: 0, reloading: true, tick: 101 })
    expect(opening.stop).not.toHaveBeenCalled()
    const delay = reloadDelay(4, true, 1000 / params.tickRate) / 1000
    const span = params.weapons[4].reloadSec - delay
    const insert = f.recorded('latch.wav')[1]
    const close = f.recorded('bolt.wav')[1]
    expect(transient(insert, .027)).toBeCloseTo(f.ctx.currentTime + delay + span * magazine.dryIn, 7)
    expect(transient(close, .732)).toBeCloseTo(f.ctx.currentTime + delay + span * magazine.closed, 7)
  })

  it('finishes the complete Longbow cycle before an immediate tactical magazine change', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 4)], { weapon: 4 })
    const action = f.recorded('bolt.wav')[0]
    expect(start(action)).toEqual([1 + bolt.sound / 1000, 0, duration('bolt.wav')])
    f.ctx.currentTime += 1 / params.tickRate
    f.frame([event(kind.reloadStart, 4, 0, 101)], { weapon: 4, reloading: true, tick: 101 })
    expect(action.stop).not.toHaveBeenCalled()
    const delay = reloadDelay(4, false, 1000 / params.tickRate) / 1000
    const span = params.weapons[4].reloadSec - delay
    expect(transient(f.recorded('latch.wav')[0], .027)).toBeCloseTo(f.ctx.currentTime + delay + span * magazine.out, 7)
    expect(transient(f.recorded('latch.wav')[0], .027)).toBeGreaterThan(1 + bolt.release / 1000)
  })

  for (const reason of ['switch', 'death', 'cancel', 'buy', 'spectate'] as const) {
    it(`cancels pending handling on ${reason}`, async () => {
      const f = await fixture()
      f.frame([event(kind.reloadStart)], { reloading: true, mag: 0 })
      const pending = f.recorded()
      expect(pending).toHaveLength(4)
      f.ctx.currentTime += .1
      f.frame([], { weapon: reason === 'switch' ? 1 : 3, hp: reason === 'death' ? 0 : 100,
        reloading: reason !== 'cancel', phase: reason === 'buy' ? layout.phase.buy : layout.phase.live,
        spectate: reason === 'spectate' ? 3 : layout.none })
      expect(pending.every(source => source.stop.mock.calls.length === 1 && source.disconnect.mock.calls.length === 1)).toBe(true)
      f.ctx.currentTime += 3
      f.frame()
      expect(f.recorded()).toHaveLength(4)
    })
  }

  it('cancels future bolt foley on a switch while allowing the already-fired report to decay', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 4)], { weapon: 4 })
    f.ctx.currentTime += .1
    f.frame([], { weapon: 1 })
    expect(f.recorded('bolt.wav')[0].stop).toHaveBeenCalledOnce()
    expect(f.recorded('longbow.wav')[0].stop).not.toHaveBeenCalled()
  })

  it('never schedules posthumous bolt handling or a reload canceled before presentation', async () => {
    const f = await fixture()
    f.frame([event(kind.shot, 4)], { weapon: 4, hp: 0 })
    expect(f.recorded('longbow.wav')).toHaveLength(1)
    expect(f.recorded('bolt.wav')).toHaveLength(0)
    f.frame([event(kind.reloadStart, 4)], { weapon: 4, hp: 0 })
    expect(f.recorded('latch.wav')).toHaveLength(0)
  })
})
