import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encodeInput, quantizePitch, quantizeYaw } from '../game/input'
import { decodeEvents, decodeView, layout } from '../game/layout'
import { Game, initSync } from '../game/pkg/cs_core.js'
import { LocalSim } from '../game/sim'
import paramsJson from '../../crates/cs-core/params/default.json?raw'
import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'

const wasm = readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url))
const { memory } = initSync({ module: wasm })
const { buttons, eventKind, playerFlags: flags } = layout

describe('WASM ABI', () => {
  it('I-24 matches every Rust wire constant, offset, flag and enumeration', () => {
    expect(JSON.parse(Game.layout_json())).toEqual(layout)
  })

  it('validates roles and configurations, routes Host methods and keeps reads pure', () => {
    expect(() => new Game(paramsJson, mapJson, 1, 1)).toThrow('Client role is reserved for S4')
    expect(() => new Game('{}', mapJson, 1, 0)).toThrow()
    using game = new Game(paramsJson, mapJson, 1, 0)
    expect(game.content_hash()).toBeGreaterThan(0)
    expect(game.set_solo(true)).toBe(true)
    expect(game.set_slot(0, layout.team.atk, 1, 0)).toBe(true)
    expect(game.set_slot(10, layout.team.atk, 1, 0)).toBe(false)
    expect(game.push_input(0, new Uint8Array())).toBe(false)
    const before = game.state_hash()
    game.view(0, 0.5)
    const view = decodeView(new DataView(memory.buffer, game.view_ptr(), game.view_len()))
    expect(view.players[0]).toMatchObject({ hp: 100, slot: 0 })
    expect(view.header).toMatchObject({ phase: layout.phase.buy, localSlot: 0 })
    expect(game.snapshot(0).length).toBe(game.view_len() - layout.view.size)
    const checkpoint = game.checkpoint()
    expect(game.los(-4, 1, 21, -4, 1, 20)).toBe(true)
    expect(game.local_input(new Uint8Array(layout.input.size))).toHaveLength(0)
    expect(game.apply_snapshot(game.snapshot(0))).toBe(false)
    expect(game.state_hash()).toBe(before)
    expect(game.resume(checkpoint.subarray(1))).toBe(false)
    expect(game.resume(checkpoint)).toBe(true)
  })

  it('rebuilds the DataView after WASM memory grows', async () => {
    const sim = await LocalSim.create(1)
    try {
      expect(sim.game.set_slot(0, layout.team.atk, 1, 0)).toBe(true)
      const before = sim.readView(0, 1)
      memory.grow(1)
      expect(sim.readView(0, 1)).toEqual(before)
    } finally {
      sim.game.free()
    }
  })

  it('walks, jumps, crouches and hits a stationary target in de_mist', () => {
    using game = new Game(paramsJson, mapJson, 0x4d495354, 0)
    expect(game.set_solo(true)).toBe(true)
    expect(game.set_slot(0, layout.team.atk, 1, 1)).toBe(true)
    // Idle human input keeps the stationary-target fixture independent of bot tactics.
    for (const slot of [1, 2, 3]) {
      expect(game.set_slot(slot, layout.team.def, 1, 1)).toBe(true)
      expect(game.command(slot, 2, 0)).toBe(true)
    }
    expect(game.command(0, 2, 0)).toBe(true)
    const read = () => {
      game.view(0, 1)
      return decodeView(new DataView(memory.buffer, game.view_ptr(), game.view_len()))
    }
    let tick = 0
    const packet = new Uint8Array(4 + layout.input.size)
    packet.set([layout.types.input, layout.proto, 1, 0])
    const step = (count: number, mask = 0, yaw = 0, pitch = 0) => {
      for (let i = 0; i < count; i++) {
        encodeInput({ seq: tick + 1, buttons: mask, yaw, pitch, weaponSel: 0, viewTick: tick }, packet.subarray(4))
        expect(game.push_input(0, packet)).toBe(true)
        game.tick()
        tick++
      }
      return read()
    }
    const start = step(1)
    expect(start.header.phase).toBe(layout.phase.live)
    const targets = start.players.slice(1)
    expect(targets).toHaveLength(3)
    expect(step(14, buttons.jump).local.position[1]).toBeGreaterThan(0.5)
    step(70)
    const crouched = step(10, buttons.crouch)
    expect(crouched.players[0].flags & flags.crouched).toBe(flags.crouched)
    expect(crouched.view.eyeHeight).toBeCloseTo(1.17)
    step(20, buttons.right)
    step(120, buttons.forward)
    let view = step(20)
    expect(view.local.position[2]).toBeLessThan(start.local.position[2] - 5)
    expect(view.players.slice(1)).toEqual(targets)
    const target = targets[2]
    for (let i = 0; i < 96 && view.local.position[0] < 3.5; i++) view = step(1, buttons.right)
    view = step(20)
    const [x, y, z] = view.local.position
    const [tx, , tz] = target.position
    const eye = y + view.view.eyeHeight
    const height = 1.43
    expect(game.los(x, eye, z, tx, height, tz)).toBe(true)
    const yaw = quantizeYaw(Math.atan2(x - tx, z - tz))
    const pitch = quantizePitch(Math.atan2(height - eye, Math.hypot(x - tx, z - tz)))
    game.take_events()
    const mag = view.local.magPistol
    expect(step(1, buttons.fire, yaw, pitch).local.magPistol).toBe(mag - 1)
    const events = decodeEvents(game.take_events())
    expect(events).toContainEqual(expect.objectContaining({ kind: eventKind.shot, slotA: 0 }))
    expect(events).toContainEqual(expect.objectContaining({ kind: eventKind.hitBody, slotA: 0, slotB: target.slot }))
  })
})
