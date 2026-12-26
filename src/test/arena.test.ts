import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { initSync } from '../game/pkg/cs_core.js'
import { practiceSeed } from '../game/session'
import { layout, shutterState } from '../game/layout'
import type { GameEvent, GameView } from '../game/layout'
import { broadcastCalls, broadcastCue, broadcastMarks } from '../audio/commentary'
import { Eliminations } from '../game/highlights'
import { Operations, shutterHint } from '../game/operations'
import type { FieldVisual } from '../render/field'
import type { GameRenderer } from '../render/renderer'
import { parseReel, ReelRecorder } from '../game/reel'
import { advance, botMatch, Director, Observer, showSeed } from '../lab/arena'

initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })
const { eventKind: k, phase, playerFlags: f } = layout

function scene(tick: number, localSlot = 0): GameView {
  return { header: { epoch: 0, roundNo: 2, phase: phase.live, tick, localSlot },
    players: Array.from({ length: 6 }, (_, slot) => ({ slot, flags: f.alive | (slot < 3 ? 0 : f.def), hp: 100 })) } as GameView
}
function event(kind: number, slotA: number, slotB: number, tickLo = 1): GameEvent {
  return { kind, slotA, slotB, tickLo, arg: 0, position: [2, 1, 4] }
}

describe('tactical feedback', () => {
  it('does not give a spectator, a team kill, or a duplicate a medal', () => {
    const kills = new Eliminations()
    const v = scene(15)
    const one = event(k.kill, 0, 3)
    expect(kills.update(v, [one, one, event(k.kill, 0, 1), event(k.kill, 2, 4)])).toBe(1)
    expect(kills.count(2)).toBe(1)
    expect(kills.update(v, [event(k.kill, 0, 4), event(k.kill, 0, 5)])).toBe(3)
    expect(kills.update(scene(16, 1), [])).toBe(0)
    v.header.roundNo++
    expect(kills.update(v, [])).toBe(0)
    expect(kills.update(v, [one])).toBe(1)
    v.header.epoch++
    expect(kills.update(v, [])).toBe(0)
  })

  it('uses timed last-known contacts and expires fields across a tick wrap', () => {
    const ops = new Operations()
    const scan = event(k.scan, 0, 255, 65532)
    const curtain = event(k.veil, 1, 255, 65532)
    const ping = event(k.reveal, 0, 4, 65535)
    const anchor = event(k.anchor, 0, 255, 65532)
    const fields: FieldVisual[] = []
    const read = (tick: number, events: GameEvent[] = []) => {
      fields.length = 0
      return ops.read(scene(tick), events, 'red', fields)
    }
    const now = read(65541, [scan, curtain, anchor, ping, ping, scan])
    expect(now.contacts).toEqual([ping.position])
    expect(now.spent).toEqual({ scan: true, anchor: true })
    expect(fields.map(item => item.kind)).toEqual(['scan', 'veil', 'anchor'])
    expect(read(65640).contacts).toEqual([])
    expect(read(65730, [event(k.disarm, 0, 3, 194)]).broken).toBe(true)
    expect(fields.map(item => item.kind)).toEqual(['veil'])
    expect(read(66000).broken).toBe(false)
    expect(fields).toEqual([])
    expect(read(1).spent).toEqual({})
  })

  it('only shows breach instructions on a closed panel in the unobstructed reticle', () => {
    const clear = () => true
    expect(shutterHint([20.5, 1.6, 4], 0, 0, 1, [], clear)).toBe(2)
    expect(shutterHint([20.5, 1.6, -6], Math.PI, 0, 5, [], clear)).toBe(1)
    expect(shutterHint([-2, 1.6, -9], 0, 0, 17, [], clear)).toBe(1)
    expect(shutterHint([-2, 1.6, -9], 0, 0, 33, [], clear)).toBe(0)
    expect(shutterHint([20.5, 1.6, 4], 0, 0, 1, [], () => false)).toBe(0)
    expect(shutterHint([20.5, 1.6, 4], 0, 0, 1,
      [{ kind: 'veil', radius: 2.6, progress: .3, position: [20.5, 1, 1], color: 'red' }], clear)).toBe(0)
    expect(shutterHint([20.5, 1.6, 4], 0, 0, 9, [], clear)).toBe(0)
    expect(shutterHint([20.5, 1.6, 4], 0, .5, 1, [], clear)).toBe(0)
    expect(shutterState(25, 1)).toBe(1)
  })

  it('accepts reproducible 32-bit seeds and varies ordinary practice games', () => {
    const rng = vi.spyOn(crypto, 'getRandomValues')
    try {
      expect(practiceSeed('?seed=0')).toBe(0)
      expect(practiceSeed('?seed=4294967295&renderer=webgl2')).toBe(4294967295)
      expect(rng).not.toHaveBeenCalled()
      for (const s of ['', '?seed=', '?seed=4294967296', '?seed=-2', '?seed=x']) practiceSeed(s)
      expect(rng).toHaveBeenCalledTimes(5)
    } finally { rng.mockRestore() }
  })
})

it('calls a real comeback once, even when the viewer changes cameras mid-play', async () => {
  const sim = await botMatch(showSeed)
  try {
    const kills = new Eliminations()
    const calls: string[] = []
    let previous: GameView['header'] | undefined
    advance(sim, 23810)
    for (let i = 0; i < 3000; i++) {
      const events: GameEvent[] = []
      if (i) advance(sim, 1, events)
      const view = sim.readView(i % 6, 1)
      kills.update(view, events)
      const cue = broadcastCue(view, previous, events, kills)
      if (cue) {
        calls.push(cue)
        expect(broadcastCue(view, view.header, events, kills)).toBeUndefined()
      }
      previous = view.header
      if (view.header.phase === phase.matchEnd) break
    }
    expect(calls).toEqual(['decider', 'clutch', 'plant', 'double', 'ace', 'defuse', 'finish'])
    expect(broadcastMarks.length).toBe(broadcastCalls.length + 1)
    for (let i = 1; i < broadcastMarks.length; i++) expect(broadcastMarks[i]).toBeGreaterThan(broadcastMarks[i - 1])
  } finally { sim.game.free() }
}, 15000)

it('reaches the deciding round in the real WASM broadcast with a playable 1v3 defuse replay', async () => {
  const sim = await botMatch(showSeed)
  const cuts = new Director(await botMatch(showSeed))
  const show = new Observer(sim, {} as GameRenderer)
  const recorder = new ReelRecorder(25)
  try {
    expect(cuts.nextPlay(0)).toBeGreaterThan(0)
    // Seek in real ticks. Never set a score, a winner or a scripted hit.
    show.seek(23810, recorder)
    const deciding = sim.readView(0, 1)
    expect(deciding.header).toMatchObject({ roundNo: 13, phase: phase.live, scoreAtk: 6, scoreDef: 6 })
    show.seek(25200, recorder)
    const before = sim.readView(0, 1)
    expect(before.players.filter(p => p.hp && (p.flags & f.def)).map(p => p.slot)).toEqual([0])
    expect(before.players.filter(p => p.hp && !(p.flags & f.def))).toHaveLength(3)
    expect(cuts.follow(before, -1)).toEqual({ slot: 0, aerial: false })
    show.seek(26794, recorder)
    expect(sim.readView(0, 1).header).toMatchObject({ phase: phase.matchEnd, reason: layout.reason.defuse, scoreAtk: 6, scoreDef: 7 })
    const reel = parseReel(recorder.finish())
    expect(reel.durationMs).toBeGreaterThan(24000)
    expect(reel.events.filter(e => e.event.kind === k.kill).map(e => e.event.slotA)).toEqual([0, 0, 0])
    expect(reel.events.filter(e => e.event.kind === k.shot).every(e => e.event.source)).toBe(true)
    expect(reel.events.filter(e => e.event.kind === k.kill).map(e => [e.event.slotB, !!(e.event.arg & 128)])).toEqual([[4, true], [5, true], [3, true]])
    expect(show.kills.count(0)).toBe(3)
  } finally { cuts.dispose(); sim.game.free() }
}, 15000)
