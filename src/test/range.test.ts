import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encodeInput, quantizePitch, quantizeYaw } from '../game/input'
import { decodeEvents, decodeView, layout } from '../game/layout'
import type { Vec3 } from '../game/layout'
import { initSync } from '../game/pkg/cs_core.js'
import { params } from '../game/sim'
import { Drill, multiplier, rankFor, RUN_SECONDS, SHELL_RADIUS, spots, stages, strike, worth } from '../lab/rangeDrill'
import { parseRecords } from '../lab/rangeRecords'
import { booth, rangeGame } from '../lab/rangeSim'

const { memory } = initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })
const { headRadius } = params.combat
type Game = ReturnType<typeof rangeGame>
const read = (game: Game) => {
  game.view(0, 1)
  return decodeView(new DataView(memory.buffer, game.view_ptr(), game.view_len()))
}
const eyeOf = (view: ReturnType<typeof read>): Vec3 =>
  [view.local.position[0], view.local.position[1] + view.view.eyeHeight, view.local.position[2]]
const open = () => true

/** Plays whole runs through the real simulation: turn towards the core, then pull the trigger. */
function play(weapon: number, seed: number, reaction: number, error: number) {
  using game = rangeGame(seed, weapon)
  const drill = new Drill(seed, weapon, headRadius, (a, b) => game.los(...a, ...b))
  const packet = new Uint8Array(4 + layout.input.size)
  packet.set([layout.types.input, layout.proto, 1, 0])
  let wobble = seed
  const noise = () => { wobble = wobble * 16807 % 2147483647; return wobble / 2147483647 * 2 - 1 }
  let fired = 0
  let offset: [number, number] = [0, 0]
  for (let tick = 1; tick <= RUN_SECONDS * 64; tick++) {
    const time = tick / 64
    const view = read(game)
    const eye = eyeOf(view)
    const target = drill.drones.find((d) => d.phase === 'up' && d.seen !== undefined && time - d.seen >= reaction)
    let buttons = 0, yaw = 0, pitch = 0
    if (target) {
      const [x, y, z] = target.position.map((value, i) => value - eye[i])
      yaw = Math.atan2(-x, -z) + offset[0] - view.view.recoilYaw
      pitch = Math.atan2(y, Math.hypot(x, z)) + offset[1] - view.view.recoilPitch
      const scoped = Boolean(view.players[0].flags & layout.playerFlags.scoped)
      if (weapon === 4 && !scoped && !view.local.fireCd && tick % 2) buttons = layout.buttons.scope
      else if ((weapon !== 4 || scoped) && time - fired > 0.22) {
        buttons = layout.buttons.fire
        fired = time
        offset = [noise() * error, noise() * error]
      }
    }
    encodeInput({ seq: tick, buttons, yaw: quantizeYaw(yaw), pitch: quantizePitch(pitch), weaponSel: 0, viewTick: tick }, packet.subarray(4))
    game.push_input(0, packet)
    game.tick()
    const eyeNow = eyeOf(read(game))
    drill.step(time, eyeNow)
    for (const event of decodeEvents(game.take_events())) {
      if (event.kind === layout.eventKind.shot && event.slotA === 0) drill.fire(eyeNow, event.position, time)
    }
  }
  expect(read(game).header.phase).toBe(layout.phase.live)
  return drill.summary()
}

describe('range rules in the real simulation', () => {
  it.each([1, 2, 3, 4])('starts weapon %i at the firing line in a live round, with full handling', (weapon) => {
    using game = rangeGame(7, weapon)
    const view = read(game)
    expect(view.header.phase).toBe(layout.phase.live)
    expect(view.players.find((p) => p.slot === 0)?.weaponId).toBe(weapon)
    expect(weapon === 1 ? view.local.reservePistol : view.local.reservePrimary).toBe(255)
    expect(view.local.position[2]).toBeCloseTo(14.85)
    expect(view.local.position[2] - 0.3).toBeGreaterThan(booth[0].max[2])
    expect(view.local.position[2] + 0.3).toBeLessThan(booth[1].min[2])
  })

  it('hides every drone behind collision and offers several from any place on the line', () => {
    using game = rangeGame(7, 3)
    const los = (a: Vec3, b: Vec3) => game.los(...a, ...b)
    const seenFrom = new Map<string, number>()
    for (let x = 18.3; x <= 25.71; x += 0.37) for (const z of [14, 14.85, 15.7]) for (const y of [1.62, 1.17]) {
      const eye: Vec3 = [x, y, z]
      let offered = 0
      for (const spot of spots) {
        const [hx, hy, hz] = spot.hidden
        const r = SHELL_RADIUS
        for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
          expect(los(eye, [hx + dx, Math.max(0.01, hy + dy), hz]), spot.id + ' hidden from ' + eye).toBe(false)
        }
        if (!los(eye, spot.shown)) continue
        if (!spot.from) offered++
        seenFrom.set(spot.id, (seenFrom.get(spot.id) ?? 0) + 1)
      }
      expect(offered, 'spots from ' + eye).toBeGreaterThanOrEqual(3)
    }
    expect([...seenFrom.keys()].sort()).toEqual(spots.map((spot) => spot.id).sort())
  })

  it('scores aimed shots with real recoil, spread and ammo, and orders skill sensibly', () => {
    const table = [1, 2, 3, 4].map((weapon) => ([[0.95, 0.03], [0.6, 0.014], [0.36, 0.006], [0.24, 0.002]] as const).map(([reaction, error]) => {
      const runs = [11, 22, 33].map((seed) => play(weapon, seed, reaction, error))
      const mean = (pick: (s: typeof runs[number]) => number) => runs.reduce((sum, run) => sum + pick(run), 0) / runs.length
      return { weapon, score: Math.round(mean((s) => s.score)), hits: mean((s) => s.hits), acc: mean((s) => s.accuracy ?? 0),
        react: mean((s) => s.reaction ?? 0), esc: mean((s) => s.escaped), rank: rankFor(mean((s) => s.score), weapon).name }
    }))
    if (process.env.RANGE_TABLE) console.table(table.flat())
    for (const rows of table) {
      expect(rows[3].score).toBeGreaterThan(rows[1].score)
      expect(rows[1].score).toBeGreaterThan(rows[0].score)
      expect(rows[3].acc).toBeGreaterThan(0.8)
    }
  })
})

describe('drill rules', () => {
  it('stops a bullet at the shell, at the core, and never behind the surface it struck', () => {
    const eye: Vec3 = [0, 1.6, 0]
    expect(strike(eye, [0, 1.6, -20], [0.1, 1.6, -10])?.offset).toBeCloseTo(0.1)
    expect(strike(eye, [0, 1.6, -9.9], [0, 1.6, -10])).toBeUndefined()
    expect(strike(eye, [0, 1.6, -20], [0, 1.6, 5])).toBeUndefined()
    expect(strike(eye, eye, [0, 1.6, -10])).toBeUndefined()
  })

  it('pays for the core, speed and streaks, and charges for misses without going negative', () => {
    expect(worth(true, 0.1, 1.9, 0)).toBe(250)
    expect(worth(false, 1.9, 1.9, 0)).toBe(100)
    expect(worth(true, 0.1, 1.9, 10)).toBe(500)
    expect(multiplier(99)).toBe(2)
    const drill = new Drill(1, 3, headRadius, open)
    expect(drill.fire([0, 0, 0], [0, 0, -1], 0)).toBeUndefined()
    expect(drill.tally).toMatchObject({ score: 0, shots: 1, hits: 0 })
  })

  it('lets ignored drones escape, respects each stage and stops launching before time runs out', () => {
    const los = (_: Vec3, to: Vec3) => !spots.some((spot) => spot.hidden === to)
    const drill = new Drill(5, 3, headRadius, los)
    const most = [0, 0, 0]
    for (let tick = 1; tick <= RUN_SECONDS * 64; tick++) {
      const time = tick / 64
      drill.step(time, [22, 1.62, 15])
      const stage = stages.findLastIndex((s) => time >= s.from)
      most[stage] = Math.max(most[stage], drill.drones.filter((d) => d.phase !== 'leave').length)
      if (time > RUN_SECONDS - 0.3) expect(drill.drones.every((d) => d.phase !== 'rise')).toBe(true)
    }
    expect(most).toEqual([1, 2, 2])
    const summary = drill.summary()
    expect(summary.escaped).toBe(summary.marks.length)
    expect(summary.escaped).toBeGreaterThan(12)
    expect(summary).toMatchObject({ score: 0, accuracy: undefined, reaction: undefined })
  })

  it('clears the lane and the streak on a pause', () => {
    const drill = new Drill(5, 3, headRadius, (_, to) => !spots.some((spot) => spot.hidden === to))
    let time = 0
    while (!drill.drones.some((d) => d.phase === 'up')) drill.step(time += 1 / 64, [22, 1.62, 15])
    const { position } = drill.drones[0]
    const hit = drill.fire([22, 1.62, 15], position, time)
    expect(hit).toMatchObject({ core: true, streak: 1 })
    drill.interrupt(time)
    expect(drill.tally.streak).toBe(0)
    expect(drill.tally.bestStreak).toBe(1)
    expect(drill.drones).toHaveLength(0)
  })

  it('reads damaged records safely', () => {
    for (const json of [null, '{', '[]', '3', '{"best":{"3":{"score":-1}}}', '{"weapon":0,"best":null}']) {
      expect(parseRecords(json)).toEqual({ weapon: 3, best: {} })
    }
    expect(parseRecords('{"weapon":4,"best":{"4":{"score":900.4,"accuracy":0.5,"reaction":0.7}}}'))
      .toEqual({ weapon: 4, best: { 4: { score: 900, accuracy: 0.5, reaction: 0.7 } } })
  })
})
