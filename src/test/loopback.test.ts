import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import paramsJson from '../../crates/cs-core/params/default.json?raw'
import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'
import { encodeInput } from '../game/input'
import { decodeEvents, decodeView, layout } from '../game/layout'
import { Game, initSync } from '../game/pkg/cs_core.js'
import { Protocol, packet } from '../net/protocol'

const { memory } = initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })
const seed = 0x4d495354

function view(game: Game, slot: number, alpha = 1) {
  game.view(slot, alpha)
  return decodeView(new DataView(memory.buffer, game.view_ptr(), game.view_len()))
}

it('I-27 converges over a seeded lossy, delayed and reordering link and preserves host authority', () => {
  using host = new Game(paramsJson, mapJson, seed, 0)
  using a = new Game(paramsJson, mapJson, seed, 1)
  using b = new Game(paramsJson, mapJson, seed, 1)
  const clients = [a, b]
  const ids = ['one', 'two']
  const slots = new Map(ids.map((id, i) => [id, i + 1]))
  const gates = [new Protocol(), new Protocol(), new Protocol()]
  const cmd = new Uint8Array(layout.input.size)
  clients.forEach((client, i) => {
    expect(host.set_slot(i + 1, i, 1, 1)).toBe(true)
    expect(client.content_hash()).toBe(host.content_hash())
  })
  expect(host.set_slot(0, 0, 1, 1)).toBe(true)
  for (let slot = 0; slot < 3; slot++) expect(host.command(slot, 2, 0)).toBe(true)
  host.tick()
  expect(view(host, 0).header.phase).toBe(layout.phase.live)
  const origins = clients.map((client, i) => {
    const slot = i + 1
    expect(client.apply_snapshot(host.snapshot(slot))).toBe(true)
    return view(client, slot).local.position
  })

  const clientHash = a.state_hash()
  const hostHash = host.state_hash()
  expect(a.set_slot(1, 1, 2, 2)).toBe(false)
  expect(a.set_online()).toBe(false)
  expect(a.set_epoch(5)).toBe(false)
  expect(a.command(1, 1, 10)).toBe(false)
  expect(a.resume(host.checkpoint())).toBe(false)
  expect(a.snapshot(1)).toHaveLength(0)
  expect(a.take_events()).toHaveLength(0)
  expect(a.push_input(1, Uint8Array.of(1, 1, 1, 0, ...cmd))).toBe(false)
  expect(a.state_hash()).toBe(clientHash)
  expect(gates[0].receive('one', host.snapshot(1), { role: 'host', slots }, 0)).toBeUndefined()
  expect(host.apply_snapshot(host.snapshot(1))).toBe(false)
  expect(host.state_hash()).toBe(hostHash)

  let rng = seed
  let t = 0
  let attempted = 0
  let lost = 0
  let reordered = 0
  const last = new Map<string, number>()
  const queue: { due: number; link: string; sent: number; receive: () => void }[] = []
  function random() {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    return rng / 2 ** 32
  }
  function send(link: string, receive: () => void) {
    attempted++
    if (random() < 0.1) {
      lost++
      return
    }
    const due = t + 80 + (random() - 0.5) * 96
    queue.push({ due, link, sent: attempted, receive })
  }
  function deliver() {
    queue.sort((a, b) => a.due - b.due)
    while (queue.length && queue[0].due <= t) {
      const next = queue.shift()!
      if ((last.get(next.link) ?? 0) > next.sent) reordered++
      last.set(next.link, Math.max(last.get(next.link) ?? 0, next.sent))
      next.receive()
    }
  }

  const moved = [0, 0]
  const hostMoved = [0, 0]
  for (let step = 1; step <= 64 * 11; step++) {
    t = step * (1000 / 64)
    deliver()
    clients.forEach((client, i) => {
      const slot = i + 1
      const buttons = step > 640 ? 0 : [layout.buttons.forward, layout.buttons.right, layout.buttons.back, layout.buttons.left][Math.floor((step - 1) / 48) % 4] |
        (step % 153 === 6 ? layout.buttons.jump : 0)
      encodeInput({ seq: step, buttons, yaw: i ? 32768 : 0, pitch: 0, weaponSel: 0, viewTick: client.view_tick() }, cmd)
      const bytes = client.local_input(cmd)
      client.tick()
      send(ids[i] + '/input', () => {
        const message = gates[0].receive(ids[i], bytes, { role: 'host', slots }, t)
        if (message?.type === packet.input) host.push_input(message.slot, message.bytes)
      })
      if (step % 16 === 0 && step <= 640) {
        const local = view(client, slot).local.position
        moved[i] = Math.max(moved[i], Math.hypot(...local.map((coordinate, axis) => coordinate - origins[i][axis])))
      }
    })
    host.tick()
    if (step % 16 === 0 && step <= 640) clients.forEach((_, i) => {
      const position = view(host, i + 1).local.position
      hostMoved[i] = Math.max(hostMoved[i], Math.hypot(...position.map((coordinate, axis) => coordinate - origins[i][axis])))
    })
    if (step % 2 === 0) clients.forEach((client, i) => {
      const bytes = host.snapshot(i + 1)
      send(ids[i] + '/snapshot', () => {
        const message = gates[i + 1].receive('host', bytes, { role: 'client', hostId: 'host', slots }, t)
        if (message?.type === packet.snapshot) client.apply_snapshot(message.bytes)
      })
    })
  }

  const errors = clients.map((client, i) => {
    const slot = i + 1
    const expected = view(host, slot).local.position
    const observed = view(client, slot).local.position
    expect(moved[i]).toBeGreaterThan(1)
    expect(hostMoved[i]).toBeGreaterThan(1)
    expect(view(client, slot).header.tick).toBeGreaterThan(690)
    expect(view(client, slot).local.velocity).toEqual([0, 0, 0])
    return Math.hypot(...expected.map((coordinate, axis) => coordinate - observed[axis]))
  })
  expect(lost / attempted).toBeGreaterThan(0.08)
  expect(lost / attempted).toBeLessThan(0.12)
  expect(reordered).toBeGreaterThan(0)
  console.log('I-27 convergence (m): ' + errors.map((value) => value.toFixed(9)).join(', ') +
    ' | packets lost ' + lost + '/' + attempted + ' | reordered ' + reordered)
  for (const error of errors) expect(error).toBeLessThanOrEqual(0.02)
})

it('rejects malformed, non-finite, out-of-bounds and stale snapshots without mutating the replica', () => {
  using host = new Game(paramsJson, mapJson, seed, 0)
  using client = new Game(paramsJson, mapJson, seed, 1)
  expect(host.set_slot(0, 0, 1, 1)).toBe(true)
  const stale = host.snapshot(0)
  host.tick()
  expect(client.apply_snapshot(host.snapshot(0))).toBe(true)
  host.tick()
  const bytes = host.snapshot(0)
  const local = layout.header.size + layout.player.size
  const invalid = (coordinate: number) => {
    const malformed = bytes.slice()
    new DataView(malformed.buffer).setFloat32(local, coordinate, true)
    return malformed
  }
  const before = client.state_hash()
  for (const bad of [stale, bytes.slice(0, -1), invalid(NaN), invalid(Infinity), invalid(300)]) {
    expect(client.apply_snapshot(bad)).toBe(false)
    expect(client.state_hash()).toBe(before)
  }
  expect(client.apply_snapshot(bytes)).toBe(true)
})



it('smooths medium local corrections, snaps large ones and interpolates other players four ticks back', () => {
  using host = new Game(paramsJson, mapJson, seed, 0)
  using client = new Game(paramsJson, mapJson, seed, 1)
  expect(host.set_slot(0, 0, 1, 1)).toBe(true)
  expect(host.set_slot(1, 1, 1, 1)).toBe(true)
  const fixture = host.snapshot(0)
  const ownX = layout.header.size + layout.player.size * 2
  const remoteX = layout.header.size + layout.player.size + layout.player.posCm
  const data = new DataView(fixture.buffer)
  const x = data.getFloat32(ownX, true)
  const rx = data.getInt16(remoteX, true)
  function snapshot(tick: number, offset: number, remote: number) {
    data.setUint32(layout.header.tick, tick, true)
    data.setFloat32(ownX, x + offset, true)
    data.setInt16(layout.header.size + layout.player.posCm, Math.round((x + offset) * 100), true)
    data.setInt16(remoteX, rx + remote, true)
    expect(client.apply_snapshot(fixture)).toBe(true)
  }
  snapshot(10, 0, 0)
  snapshot(12, 0.01, 20)
  expect(view(client, 0, 0).local.position[0]).toBeCloseTo(x + 0.01, 4)
  snapshot(14, 0.6, 40)
  expect(view(client, 0, 0).local.position[0]).toBeCloseTo(x + 0.01, 4)
  const remote = (alpha: number) => view(client, 0, alpha).players.find((p) => p.slot === 1)?.position[0]
  expect(remote(0)).toBeCloseTo(rx / 100, 3)
  client.tick()
  expect(remote(0)).toBeCloseTo((rx + 10) / 100, 3)
  for (let n = 0; n < 6; n++) client.tick()
  expect(view(client, 0, 0).local.position[0]).toBeCloseTo(x + 0.6, 4)
  snapshot(16, 3, 60)
  expect(view(client, 0, 0).local.position[0]).toBeCloseTo(x + 3, 4)
})

it('predicts the same spread impacts as the host while running and firing automatically', () => {
  const params = JSON.parse(paramsJson)
  params.economy.startMoney = 8_000
  const configured = JSON.stringify(params)
  using host = new Game(configured, mapJson, seed, 0)
  using client = new Game(configured, mapJson, seed, 1)
  expect(host.set_slot(0, layout.team.atk, 1, 1)).toBe(true)
  expect(host.set_slot(1, layout.team.def, 1, 1)).toBe(true)
  expect(host.command(0, 1, 3)).toBe(true)
  expect(host.command(0, 2, 0)).toBe(true)
  expect(host.command(1, 2, 0)).toBe(true)
  host.tick()
  expect(client.apply_snapshot(host.snapshot(0))).toBe(true)
  const yaw = view(host, 0).players[0].yaw
  const cmd = new Uint8Array(layout.input.size)
  let shots = 0
  for (let seq = 1; seq <= 50; seq++) {
    encodeInput({
      seq, buttons: layout.buttons.forward | layout.buttons.fire, yaw, pitch: 0,
      weaponSel: layout.weaponSelection.none, viewTick: client.view_tick(),
    }, cmd)
    expect(host.push_input(0, client.local_input(cmd))).toBe(true)
    client.tick()
    host.tick()
    const confirmed = decodeEvents(host.take_events()).find((event) => event.kind === layout.eventKind.shot)
    const prediction = client.take_predicted_shots()
    if (confirmed) {
      expect(prediction).toHaveLength(5)
      const [counter, weapon, x, y, z] = prediction
      expect(counter).toBe(++shots)
      expect(weapon).toBe(confirmed.arg)
      const [X, Y, Z] = confirmed.position
      expect(Math.hypot(x - X, y - Y, z - Z)).toBeLessThan(0.12)
    } else {
      expect(prediction).toHaveLength(0)
    }
  }
  expect(shots).toBeGreaterThanOrEqual(4)
  expect(host.take_predicted_shots()).toHaveLength(0)
  expect(client.take_predicted_shots()).toHaveLength(0)
})
