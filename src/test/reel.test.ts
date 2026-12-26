import { describe, expect, it } from 'vitest'
import { layout } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { Operations } from '../game/operations'
import { parseReel, reelLimits, ReelRecorder, sampleReel } from '../game/reel'
import type { Reel } from '../game/reel'
import type { FieldVisual } from '../render/field'

const { eventKind: kinds, phase, playerFlags: flags } = layout

function player(slot: number, patch: Partial<GameView['players'][number]> = {}): GameView['players'][number] {
  return {
    slot, flags: flags.alive | flags.grounded | (slot > 2 ? flags.def : 0), position: [slot, 0, 0], yaw: 0, pitch: 0,
    hp: 100, weaponId: 1, shotSeq: 0, kills: 0, deaths: 0, ...patch,
  }
}

function world(tick: number, header: Partial<GameView['header']> = {}, players = [player(0), player(3)]): GameView {
  return {
    header: {
      flags: 1, tick, ackSeq: 0, phase: phase.live, roundNo: 1, scoreAtk: 0, scoreDef: 0, phaseTicksLeft: 6400,
      bombState: layout.bombState.carried, bombSlot: 0, bombPosition: [0, 0, 0], plantProgress: 0, defuseProgress: 0,
      winner: 0, reason: 0, localSlot: 0, epoch: 0, ...header,
    },
    players,
    local: {
      position: [0, 0, 0], velocity: [0, 0, 0], spray: 0, money: 800, armor: 0, crouchTicks: 0, primaryId: layout.none,
      magPrimary: 0, reservePrimary: 0, magPistol: 12, reservePistol: 24, fireCd: 0, reloadLeft: 0, switchLeft: 0,
      shotCounter: 0, prevButtons: 0,
    },
    view: { recoilPitch: 0, recoilYaw: 0, spreadRad: 0, eyeHeight: 1.62, noiseLevel: 0, interact: 0, spectateSlot: layout.none },
  }
}

const event = (tickLo: number, patch: Partial<GameEvent> = {}): GameEvent => ({
  kind: kinds.footstep, slotA: 0, slotB: layout.none, arg: 0, position: [0, 0, 0], tickLo: tickLo & 0xffff, ...patch,
})

function record(...views: GameView[]): Reel {
  const recorder = new ReelRecorder()
  for (const view of views) recorder.push(view, [])
  const reel = recorder.finish()
  if (!reel) throw new Error('Nothing was recorded')
  return reel
}

describe('ReelRecorder', () => {
  it('keeps the last 20 seconds at about 13 Hz with every event of that window', () => {
    const recorder = new ReelRecorder()
    const last = 64 * 60
    for (let tick = 1; tick <= last; tick++) recorder.push(world(tick), [event(tick)])
    const reel = recorder.finish()!
    expect(reel.durationMs).toBeGreaterThan(19_900)
    expect(reel.durationMs).toBeLessThanOrEqual(20_000)
    const rate = (reel.frames.length - 1) / (reel.durationMs / 1000)
    expect(rate).toBeGreaterThan(12)
    expect(rate).toBeLessThan(16)
    const first = reel.frames[0].view.header.tick
    expect(reel.events.map((e) => e.event.tickLo)).toEqual(Array.from({ length: last - first + 1 }, (_, i) => first + i))
    expect(() => parseReel(reel)).not.toThrow()
  })

  it('retains a broadcast clutch for 25 seconds without changing ordinary recordings', () => {
    const ordinary = new ReelRecorder()
    const broadcast = new ReelRecorder(25)
    for (let tick = 0; tick <= 64 * 40; tick++) {
      ordinary.push(world(tick), [])
      broadcast.push(world(tick), [])
    }
    expect(ordinary.finish()!.durationMs).toBe(20_000)
    const reel = broadcast.finish()!
    expect(reel.durationMs).toBe(25_000)
    expect(reel.frames.length).toBeLessThanOrEqual(reelLimits.frames)
    expect(parseReel(reel).durationMs).toBe(25_000)
  })

  it('stays within the frame limit whatever the frame timing', () => {
    for (let step = 1; step <= 9; step++) {
      const recorder = new ReelRecorder()
      for (let tick = 3; tick < 4000; tick += step) {
        recorder.push(world(tick), [])
        expect(recorder.finish()!.frames.length).toBeLessThanOrEqual(reelLimits.frames)
      }
      expect(() => parseReel(recorder.finish())).not.toThrow()
    }
  })

  it('shortens the window when events exceed the limit', () => {
    const recorder = new ReelRecorder()
    for (let tick = 1; tick <= 640; tick++) recorder.push(world(tick), Array.from({ length: 20 }, () => event(tick)))
    const reel = recorder.finish()!
    expect(reel.events.length).toBeLessThanOrEqual(reelLimits.events)
    const first = reel.frames[0].view.header.tick
    expect(reel.events).toHaveLength((640 - first + 1) * 20)
  })

  it('includes the newest view and events even between samples', () => {
    const recorder = new ReelRecorder()
    recorder.push(world(10), [])
    recorder.push(world(12), [event(12)])
    const reel = recorder.finish()!
    expect(reel.durationMs).toBe(31.25)
    expect(reel.events).toMatchObject([{ atMs: 31.25 }])
  })

  it('carries charges across a sliding sample boundary without moving their original ticks', () => {
    const recorder = new ReelRecorder()
    const start = 65_600
    const anchor = event(start - 2000, { kind: kinds.anchor })
    const veil = event(start - 128, { kind: kinds.veil })
    recorder.push(world(start - 2000), [anchor, event(start - 2000)])
    recorder.push(world(start - 128), [veil])
    recorder.push(world(start - 5), [])
    recorder.push(world(start - 2), [event(start - 2, { kind: kinds.scan })])
    recorder.push(world(start), [])
    recorder.push(world(start + 256), [event(start + 256, { kind: kinds.disarm })])
    recorder.push(world(start + 1277), []) // The cutoff is three ticks before the first retained sample.
    const reel = parseReel(JSON.parse(JSON.stringify(recorder.finish())))
    expect(reel.frames[0].view.header.tick).toBe(start)
    expect(reel.events.map(e => e.atMs)).toEqual([0, 0, 0, 4000])
    expect(reel.events[0].event).toEqual(anchor)
    expect(reel.events[1].event).toEqual(veil)
    const { view, events } = sampleReel(reel, 0, -1)
    const fields: FieldVisual[] = []
    const ops = new Operations()
    expect(ops.read(view, events, 'red', fields).spent).toEqual({ anchor: true, veil: true, scan: true })
    expect(fields.map(f => f.kind)).toEqual(['anchor', 'veil', 'scan'])
    expect(fields[1].progress).toBeCloseTo(2 / 6)
    const later = sampleReel(reel, 4000, 0)
    fields.length = 0
    expect(ops.read(later.view, later.events, 'red', fields).broken).toBe(true)
    expect(fields).toEqual([])
    recorder.push(world(start + 1600), [])
    const after = sampleReel(recorder.finish()!, 0, -1)
    ops.reset()
    const intel = ops.read(after.view, after.events, 'red', fields)
    expect(intel.spent).toEqual({ anchor: true, veil: true, scan: true })
    expect(intel.broken).toBe(false)
    expect(fields).toEqual([])
    recorder.push(world(start + 1601, { roundNo: 2 }), [])
    expect(recorder.finish()!.events).toEqual([])
  })

  it('bounds carried state by owner or reveal target and keeps the latest stamp on late delivery', () => {
    const recorder = new ReelRecorder()
    const reveal = (tick: number, slotA: number, slotB: number) => event(tick, { kind: kinds.reveal, slotA, slotB })
    recorder.push(world(65_535), [reveal(65_535, 0, 3)])
    recorder.push(world(65_540), [reveal(65_540, 1, 3), reveal(65_540, 1, 4), reveal(65_531, 0, 3)])
    recorder.push(world(67_000), [])
    expect(recorder.finish()!.events.map(e => e.event)).toEqual([reveal(65_540, 1, 3), reveal(65_540, 1, 4)])
  })

  it('preserves operations even when one sample cell exhausts the event budget', () => {
    const recorder = new ReelRecorder()
    const anchor = event(10, { kind: kinds.anchor })
    const disarm = event(11, { kind: kinds.disarm })
    recorder.push(world(10), [anchor])
    recorder.push(world(11), [disarm, ...Array(reelLimits.events).fill(event(11))])
    const reel = parseReel(recorder.finish())
    expect(reel.frames[0].view.header.tick).toBe(11)
    expect(reel.events).toHaveLength(reelLimits.events)
    expect(reel.events.slice(0, 2)).toEqual([{ atMs: 0, event: anchor }, { atMs: 0, event: disarm }])
    expect(anchor.tickLo).toBe(10)
    expect(Object.isFrozen(anchor)).toBe(false)
  })

  it.each([
    ['a buy phase', world(20, { phase: phase.buy }), true],
    ['another round', world(20, { roundNo: 2 }), false],
    ['another game', world(1), false],
    ['another host', world(20, { epoch: 1 }), false],
    ['another slot', world(20, { localSlot: 3 }), false],
  ])('starts over after %s', (_, next, empty) => {
    const recorder = new ReelRecorder()
    recorder.push(world(10), [event(10)])
    recorder.push(next, [])
    if (empty) expect(recorder.finish()).toBeUndefined()
    else expect(recorder.finish()).toMatchObject({ durationMs: 0, frames: [{ view: next }], events: [] })
  })

  it('stops at the first match-end view and resumes with the next match', () => {
    const recorder = new ReelRecorder()
    recorder.push(world(10), [])
    recorder.push(world(12, { phase: phase.matchEnd, winner: 1, reason: 1 }), [event(12)])
    const reel = recorder.finish()!
    expect(reel).toMatchObject({ durationMs: 31.25, events: [{ atMs: 31.25 }] })
    for (let tick = 13; tick < 3000; tick++) recorder.push(world(tick, { phase: phase.matchEnd }), [event(tick)])
    expect(recorder.finish()).toEqual(reel)
    recorder.push(world(3000), [])
    expect(recorder.finish()?.frames).toHaveLength(1)
  })

  it('returns nothing before the first push and after clear', () => {
    const recorder = new ReelRecorder()
    expect(recorder.finish()).toBeUndefined()
    recorder.push(world(1, { phase: phase.matchEnd }), [])
    expect(recorder.finish()).toBeUndefined()
    recorder.push(world(10), [])
    recorder.clear()
    expect(recorder.finish()).toBeUndefined()
  })

  it('is isolated from its inputs, later recording and playback results', () => {
    const recorder = new ReelRecorder()
    const view = world(10)
    const step = event(10)
    recorder.push(view, [step])
    view.players[0].position[0] = 99
    step.position[0] = 99
    const reel = recorder.finish()!
    const before = JSON.stringify(reel)
    recorder.push(world(20), [event(20)])
    const sample = sampleReel(reel, 0, -1)
    sample.view.players[0].position[0] = 50
    sample.events[0].position[0] = 50
    expect(JSON.stringify(reel)).toBe(before)
    expect(reel.frames[0].view.players[0].position).toEqual([0, 0, 0])
    expect(reel.events[0].event.position).toEqual([0, 0, 0])
    expect(Object.isFrozen(reel.frames[0].view.players[0].position)).toBe(true)
    expect(() => { (reel.events as unknown[]).push(1) }).toThrow(TypeError)
  })
})

describe('sampleReel', () => {
  const step = reelLimits.sampleMs

  it('interpolates motion and takes the short way around for yaw', () => {
    const reel = record(
      world(10, { phaseTicksLeft: 100 }, [player(0, { yaw: 65_000, position: [0, 0, 0] }), player(3, { yaw: 500 })]),
      world(15, { phaseTicksLeft: 95 }, [player(0, { yaw: 1000, position: [2, 1, -4] }), player(3, { yaw: 65_036 })]),
    )
    const { view } = sampleReel(reel, step / 2)
    expect(view.players[0]).toMatchObject({ position: [1, 0.5, -2], yaw: 232 })
    expect(view.players[1].yaw).toBe(0)
    expect(view.header.phaseTicksLeft).toBe(98)
    expect(sampleReel(reel, 0).view).toEqual(reel.frames[0].view)
    expect(sampleReel(reel, step).view).toEqual(reel.frames[1].view)
  })

  it('clamps time, including invalid values', () => {
    const reel = record(world(10), world(15), world(20))
    expect(sampleReel(reel, -5).view.header.tick).toBe(10)
    expect(sampleReel(reel, NaN).view.header.tick).toBe(10)
    expect(sampleReel(reel, Infinity).view.header.tick).toBe(20)
  })

  it('never moves a corpse, a dying player or a replaced player', () => {
    const at = (x: number, patch: Partial<GameView['players'][number]>) => player(3, { position: [x, 0, 0], ...patch })
    const dead = { hp: 0, flags: flags.def }
    for (const [a, b] of [
      [at(0, dead), at(4, dead)], [at(0, {}), at(4, dead)], [at(0, dead), at(4, {})],
      [at(0, {}), at(4, { flags: flags.alive | flags.def | flags.bot })],
    ]) {
      const reel = record(world(10, {}, [player(0), a]), world(15, {}, [player(0), b]))
      expect(sampleReel(reel, step / 2).view.players[1]).toEqual(a)
    }
  })

  it('cuts between spectated players and holds still over recording gaps', () => {
    const from = world(10)
    const cut = world(15)
    cut.view.spectateSlot = 3
    cut.view.eyeHeight = 1.17
    expect(sampleReel(record(from, cut), step / 2).view.view).toEqual(from.view)
    const moved = [player(0, { position: [9, 0, 0] })]
    expect(sampleReel(record(from, world(74, {}, moved)), 900).view.players[0].position).toEqual([0, 0, 0])
  })

  it('returns each event exactly once in order when given the previous time', () => {
    const recorder = new ReelRecorder()
    for (let tick = 10; tick <= 200; tick++) recorder.push(world(tick), [event(tick), event(tick, { kind: kinds.hitBody })])
    const reel = recorder.finish()!
    const seen: GameEvent[] = []
    let previous = -1
    for (let ms = 0; previous < reel.durationMs; ms += 16.7) {
      seen.push(...sampleReel(reel, ms, previous).events)
      previous = Math.min(ms, reel.durationMs)
    }
    expect(seen).toEqual(reel.events.map((e) => e.event))
    expect(sampleReel(reel, 500, 500).events).toEqual([])
    expect(sampleReel(reel, 0, 900).events).toEqual([])
  })
})

describe('parseReel', () => {
  const recorder = new ReelRecorder()
  recorder.push(world(10), [event(10, { source: [1, 2, 3] })])
  recorder.push(world(15), [event(15, { kind: kinds.kill, slotB: 3, arg: 0x81 })])
  const reel = recorder.finish()!
  type Draft = { -readonly [K in keyof Reel]: any }
  const edit = (change: (draft: Draft) => void) => {
    const draft: Draft = structuredClone(reel)
    change(draft)
    return draft
  }

  it('keeps both breaches through replay and holds state until a sampled hit', () => {
    const parsed = parseReel(record(world(10, { flags: 5 }), world(15, { flags: 41 })))
    expect(sampleReel(parsed, 30).view.header.flags).toBe(5)
    expect(sampleReel(parsed, parsed.durationMs).view.header.flags).toBe(41)
  })

  it('round-trips through JSON into a frozen copy', () => {
    const text = JSON.stringify(parseReel(reel))
    const parsed = parseReel(JSON.parse(text))
    expect(parsed).toEqual(reel)
    expect(JSON.stringify(parsed)).toBe(text)
    expect(Object.isFrozen(parsed.frames[0].view.local)).toBe(true)
  })

  it.each<[string, (draft: Draft) => void]>([
    ['no frames', (d) => { d.frames = [] }],
    ['too many frames', (d) => { d.frames = Array(reelLimits.frames + 1).fill(d.frames[0]) }],
    ['too many events', (d) => { d.events = Array(reelLimits.events + 1).fill(d.events[0]) }],
    ['a long duration', (d) => { d.durationMs = 1e9 }],
    ['a wrong duration', (d) => { d.durationMs = 10 }],
    ['frames out of order', (d) => { d.frames.reverse() }],
    ['frame time not matching its tick', (d) => { d.frames[1].view.header.tick++ }],
    ['events out of order', (d) => { d.events.reverse() }],
    ['a round change', (d) => { d.frames[1].view.header.roundNo = 2 }],
    ['a buy phase', (d) => { d.frames[0].view.header.phase = phase.buy }],
    ['an impossible shutter state', (d) => { d.frames[0].view.header.flags = 13 }],
    ['unknown flags', (d) => { d.frames[0].view.header.flags = 65 }],
    ['a wire snapshot in place of a view', (d) => { d.frames[0].view.header.flags = 0 }],
    ['a slot without a model', (d) => { d.frames[0].view.players[0].slot = 10 }],
    ['a duplicate slot', (d) => { d.frames[0].view.players[0].slot = 3 }],
    ['an unknown weapon', (d) => { d.frames[0].view.players[0].weaponId = 200 }],
    ['a null coordinate', (d) => { d.frames[0].view.players[0].position[1] = null }],
    ['a distant coordinate', (d) => { d.frames[0].view.players[0].position[1] = 1e30 }],
    ['NaN', (d) => { d.frames[0].view.view.eyeHeight = NaN }],
    ['a short vector', (d) => { d.events[0].event.position = [0, 0] as unknown as Vec3 }],
    ['an unknown event', (d) => { d.events[0].event.kind = 200 }],
    ['an unknown kill weapon', (d) => { d.events[1].event.arg = 0x7f }],
    ['an extra field', (d) => { d.frames[0].view.room = 'ABCDE' }],
    ['a missing field', (d) => { delete d.frames[0].view.local.money }],
  ])('rejects %s', (_, change) => {
    expect(() => parseReel(edit(change))).toThrow()
  })

  it.each([null, undefined, 1, 'x', [], {}])('rejects %j', (value) => {
    expect(() => parseReel(value)).toThrow(TypeError)
  })
})
