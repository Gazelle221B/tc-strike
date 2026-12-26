import { readFileSync } from 'node:fs'
import { DELIVERY_RELIABLE, DELIVERY_UNRELIABLE_ORDERED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistlib-web'
import { expect, it } from 'vitest'
import paramsJson from '../../crates/cs-core/params/default.json?raw'
import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'
import { encodeInput } from '../game/input'
import { decodeView, layout } from '../game/layout'
import { Game, initSync } from '../game/pkg/cs_core.js'
import type { MistListener } from '../net/mistNode'
import { encodeControl, packet, PROTO } from '../net/protocol'
import type { Member } from '../net/protocol'
import { initialRoom, migrationCandidates, Room, roomCode, selectHost } from '../net/room'
import type { Candidate } from '../net/room'

const { memory } = initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })
const seed = 42

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length < 2) return [[...items]]
  return items.flatMap((item, i) => permutations(items.filter((_, j) => i !== j)).map((rest) => [item, ...rest]))
}

it('I-26 selects the same host in every BEACON arrival order', () => {
  const make = (id: string, epoch: number, hostSince: number): Candidate =>
    ({ id, epoch, hostSince, tick: 0, humans: 1, max: 6, hash: 1 })
  const candidates = [make('A', 0, 100), make('B', 2, 250), make('C', 2, 200), make('D', 2, 200)]
  for (const order of permutations(candidates)) expect(selectHost(order)?.id).toBe('C')
  expect(selectHost([])).toBeUndefined()
  expect(roomCode(' abjz2 ')).toBe('ABJZ2')
  for (const code of ['ABCIO', 'ABC10', 'ABCD', 'ABCDE1']) expect(roomCode(code)).toBeUndefined()
})

it('I-26 elects replacement hosts by ascending human slot for every roster order', () => {
  const players: Member[] = [
    { slot: 0, id: 'oldHost', team: 0, name: 'Host', bot: false },
    { slot: 1, id: '', team: 0, name: 'Bot', bot: true },
    { slot: 3, id: 'zeta', team: 1, name: 'Zeta', bot: false },
    { slot: 2, id: 'alpha', team: 1, name: 'Alpha', bot: false },
  ]
  for (const order of permutations(players))
    expect(migrationCandidates(order, 'oldHost').map((p) => p.id)).toEqual(['alpha', 'zeta'])
})

it('joins with a scoped transport, possesses a bot, then resumes Buy without a second JOIN', async () => {
  let now = 0
  const connected = new Map<string, string>()
  const listeners = new Map<string, MistListener>()
  const queued: (() => void)[] = []
  const sent: { from: string; type: number }[] = []
  const positions: unknown[][] = []
  const drill = () => { while (queued.length) queued.shift()!() }
  function mount(id: string) {
    let game = new Game(paramsJson, mapJson, seed, 0)
    let slot = 0
    let info = initialRoom
    let resumed = false
    const view = () => {
      game.view(slot, 1)
      return decodeView(new DataView(memory.buffer, game.view_ptr(), game.view_len()))
    }
    const setup = () => {
      game.set_solo(true)
      for (let s = 0; s < 6; s++) game.set_slot(s, Number(s >= 3), s === 0 ? 1 : 2, 1)
    }
    setup()
    const room = new Room({
      hash: game.content_hash(), name: () => id, view,
      possess: (s, team, bot) => {
        if (!bot) game.set_online()
        return game.set_slot(s, team, bot ? 2 : 1, 1)
      },
      snapshot: (s) => game.snapshot(s), checkpoint: () => game.checkpoint(),
      input: (s, bytes) => { game.push_input(s, bytes) },
      command: (s, kind, arg) => { game.command(s, kind, arg) },
      applySnapshot: (bytes) => game.apply_snapshot(bytes), events: () => {},
      becomeClient: (s, value) => { game.free(); game = new Game(paramsJson, mapJson, value, 1); slot = s },
      becomeHost: (s, value, epoch, members, checkpoint) => {
        game.free()
        game = new Game(paramsJson, mapJson, value, 0)
        resumed = checkpoint !== undefined && game.resume(checkpoint)
        game.set_epoch(epoch)
        for (const p of members) game.set_slot(p.slot, p.team, p.bot ? 2 : 1, 1)
        slot = s
        return resumed
      },
      fallback: () => { game.free(); game = new Game(paramsJson, mapJson, seed, 0); slot = 0; setup() },
    }, seed, (value) => { info = value }, {
      now: () => now, wallTime: () => 1000 + now,
      subscribe: (receive) => { listeners.set(id, receive); return () => { listeners.delete(id) } },
      connect: async () => ({ id, node: {
        joinRoomAsync: async (roomId) => { connected.set(id, roomId) },
        leaveRoomAsync: async () => { connected.delete(id) },
        updatePosition: (...args) => { positions.push(args) },
        sendMessage: (target, data, delivery, roomId) => {
          expect(roomId).toBe('tc-strike:v1:ABCDE')
          expect(data).toBeInstanceOf(Uint8Array)
          const bytes = (data as Uint8Array).slice()
          const type = bytes[0]
          const expected = type === packet.input || type === packet.snapshot ? DELIVERY_UNRELIABLE_ORDERED : DELIVERY_RELIABLE
          expect(delivery).toBe(expected)
          sent.push({ from: id, type })
          for (const [recipient, joined] of connected) {
            if (recipient !== id && (!target || target === recipient) && joined === roomId)
              queued.push(() => listeners.get(recipient)?.(EVENT_RAW, id, bytes, joined))
          }
        },
      } }),
    })
    return {
      room, view, get info() { return info }, get resumed() { return resumed }, get game() { return game },
      dispose: () => { room.dispose(); game.free() },
    }
  }

  const host = mount('original-host')
  const first = mount('first-peer')
  const second = mount('second-peer')
  try {
    await host.room.open('ABCDE')
    now = 2500
    host.room.update(now)
    expect(host.info.status).toBe('host')
    await first.room.open('abcde')
    await second.room.open('ABCDE')
    now = 3500
    host.room.update(now)
    drill()
    now = 5000
    first.room.update(now)
    second.room.update(now)
    drill()
    expect(host.info.humans).toBe(3)
    expect(first.info.localSlot).toBe(3)
    expect(second.info.localSlot).toBe(1)
    expect(first.info.status).toBe('client')
    expect(second.info.status).toBe('client')
    const sendBeacon = (recipient: string, epoch: number) => listeners.get(recipient)?.(
      EVENT_RAW, 'outsider', encodeControl(packet.beacon, {
        epoch, hostSince: 0, tick: 0, humans: 1, max: 6, hash: host.game.content_hash(),
      }), 'tc-strike:v1:ABCDE')
    const original = host.game
    const state = original.state_hash()
    sendBeacon('original-host', 0)
    sendBeacon('original-host', 5)
    sendBeacon('first-peer', 0)
    sendBeacon('first-peer', 5)
    expect(host.info.status).toBe('host')
    expect(host.info.humans).toBe(3)
    expect(host.game).toBe(original)
    expect(host.game.state_hash()).toBe(state)
    expect(first.info.status).toBe('client')
    expect(first.info.localSlot).toBe(3)
    expect(positions.every((p) => p[0] === 0 && p[1] === 0 && p[2] === 0 && p[3] === 'tc-strike:v1:ABCDE')).toBe(true)
    expect((first.view().players.find((p) => p.slot === 3)?.flags ?? layout.playerFlags.bot) & layout.playerFlags.bot).toBe(0)
    // Spoofed commands have no access to an already possessed slot.
    listeners.get('original-host')?.(EVENT_RAW, 'outsider', Uint8Array.of(packet.command, PROTO, 1, 10), 'tc-strike:v1:ABCDE')
    listeners.get('original-host')?.(EVENT_RAW, 'outsider', encodeControl(packet.leave, {}), 'tc-strike:v1:ABCDE')
    host.game.tick()
    expect(host.info.humans).toBe(3)
    expect(host.view().local.armor).toBe(0)

    const joins = sent.filter((p) => p.type === packet.join).length
    connected.delete('original-host')
    // Deliver failure to the higher slot first so it must wait for the elected peer.
    listeners.get('first-peer')?.(EVENT_PEER_DISCONNECTED, 'original-host', null, 'tc-strike:v1:ABCDE')
    expect(first.info.status).toBe('migrating')
    listeners.get('second-peer')?.(EVENT_PEER_DISCONNECTED, 'original-host', null, 'tc-strike:v1:ABCDE')
    expect(second.info.status).toBe('host')
    expect(second.resumed).toBe(true)
    const migrated = second.game
    const resumedState = migrated.state_hash()
    sendBeacon('second-peer', 5)
    sendBeacon('second-peer', 0)
    expect(second.info.status).toBe('host')
    expect(second.game).toBe(migrated)
    expect(second.game.state_hash()).toBe(resumedState)
    drill()
    expect(first.info.status).toBe('client')
    expect(first.info.localSlot).toBe(3)
    expect(first.info.humans).toBe(2)
    expect(first.info.migration).toContain('Restarting the round')
    expect(sent.filter((p) => p.type === packet.join)).toHaveLength(joins)
    second.game.tick()
    second.game.tick()
    second.room.hostStep(2, new Uint8Array(), false, now)
    drill()
    expect(first.view().header).toMatchObject({ epoch: 1, phase: layout.phase.buy })

    const input = new Uint8Array(layout.input.size)
    encodeInput({ seq: 1, buttons: 0, yaw: 32768, pitch: 0, weaponSel: 0, viewTick: 0 }, input)
    first.room.sendInput(first.game.local_input(input), 1, now)
    drill()
    second.game.tick()
    second.game.tick()
    now += 32
    second.room.hostStep(4, new Uint8Array(), false, now)
    drill()
    expect(first.info.ping).toBe(32)
    now += 5000
    second.room.update(now)
    expect(second.info.humans).toBe(1)
    expect(second.info.members.find((p) => p.slot === 3)?.bot).toBe(true)
  } finally {
    host.dispose()
    first.dispose()
    second.dispose()
  }
})
