import { describe, expect, it, vi } from 'vitest'
import { layout } from '../game/layout'
import { encodeControl, packet, PROTO, Protocol } from '../net/protocol'
import type { Authority } from '../net/protocol'

const host: Authority = { role: 'host', slots: new Map([['known', 4]]) }
const client: Authority = { role: 'client', hostId: 'host', slots: new Map() }
const input = Uint8Array.of(packet.input, PROTO, 1, 0, ...new Uint8Array(layout.input.size))
const cmd = Uint8Array.of(packet.command, PROTO, 1, 10)
const join = encodeControl(packet.join, { proto: PROTO, hash: 1, name: 'Alice' })
const welcome = encodeControl(packet.welcome, { slot: 1, seed: 2, tick: 3 })

function ingress(gate: Protocol, from: string, raw: unknown, authority: Authority, now: number,
  wasm: (slot: number, packet: Uint8Array) => void) {
  const parsed = gate.receive(from, raw, authority, now)
  if (parsed && 'bytes' in parsed) wasm('slot' in parsed ? parsed.slot : -1, parsed.bytes)
  return parsed
}

describe('I-25 protocol ingress', () => {
  it('keeps both shutter states across the wire without accepting local view flags or impossible states', () => {
    const { header: h, player: p, local: l } = layout
    const snapshot = new Uint8Array(h.size + p.size + l.size)
    snapshot.set([packet.snapshot, PROTO, 0, 1])
    snapshot[h.roundNo] = 1
    snapshot[h.bombSlot] = snapshot[h.size + p.size + l.primaryId] = layout.none
    for (const phase of [layout.phase.buy, layout.phase.live, layout.phase.bombPlanted, layout.phase.roundEnd]) {
      snapshot[h.phase] = phase
      for (let flags = 0; flags < 256; flags++) {
        snapshot[h.flags] = flags
        const valid = phase === layout.phase.buy ? [0] : [0, 4, 8, 16, 20, 24, 32, 36, 40]
        expect(!!new Protocol().receive('host', snapshot, client, 0)).toBe(valid.includes(flags))
      }
    }
  })

  it('uses the same button mask for input history and authoritative previous buttons', () => {
    const gate = new Protocol()
    const { header: h, player: p, local: l, input: i, buttons: b } = layout
    const snapshot = new Uint8Array(h.size + p.size + l.size)
    snapshot.set([packet.snapshot, PROTO, 0, 1])
    snapshot[h.roundNo] = 1
    snapshot[h.bombSlot] = snapshot[h.size + p.size + l.primaryId] = layout.none
    const inputs = new Uint8Array(4 + 3 * i.size)
    inputs.set([packet.input, PROTO, 3, 0])
    for (let n = 0; n < 3; n++) inputs[4 + n * i.size + i.seq] = n + 1
    for (const mask of [b.scan, b.veil, b.anchor, b.scan | b.veil | b.anchor | b.fire, 0x4000, 0x8000]) {
      new DataView(inputs.buffer).setUint16(4 + i.size + i.buttons, mask, true)
      new DataView(snapshot.buffer).setUint16(h.size + p.size + l.prevButtons, mask, true)
      expect(Boolean(gate.receive('known', inputs, host, 0))).toBe(mask < 0x4000)
      expect(Boolean(gate.receive('host', snapshot, client, 0))).toBe(mask < 0x4000)
    }
  })

  it('validates deployments, contacts, destroyed and withdrawn anchors in mixed event batches', () => {
    const gate = new Protocol()
    const { eventKind: k, none } = layout
    const receive = (kind: number, owner: number, target: number, arg = 0) => gate.receive('host',
      Uint8Array.of(packet.events, PROTO, 2, 1, k.shot, 0, none, 1, ...new Uint8Array(8),
        kind, owner, target, arg, ...new Uint8Array(8)), client, 0)
    for (const kind of [k.scan, k.veil, k.anchor, k.reveal, k.disarm]) {
      const target = kind === k.reveal ? 3 : none
      expect(receive(kind, 0, target)).toBeDefined()
      expect(receive(kind, none, target)).toBeUndefined()
      expect(receive(kind, 0, target, 1)).toBeUndefined()
    }
    expect(receive(k.disarm, 0, 3)).toBeDefined()
    expect(receive(k.reveal, 0, 0)).toBeUndefined()
    expect(receive(k.reveal, 0, none)).toBeUndefined()
    expect(receive(k.anchor, 0, 3)).toBeUndefined()
  })

  it('drops invalid types, versions, sizes and binary fields before calling WASM', () => {
    const gate = new Protocol()
    const wasm = vi.fn()
    const shortInput = input.slice(0, -1)
    const reservedInput = input.slice()
    reservedInput[4 + layout.input.reserved] = 9
    const badSnapshot = new Uint8Array(layout.maxSnapshotLen)
    badSnapshot.set([packet.snapshot, PROTO, layout.snapshotFlags.view, 10])
    const badEvents = Uint8Array.of(packet.events, PROTO, 1, 0, ...new Uint8Array(layout.event.size))
    const badCheckpoint = new Uint8Array(28)
    badCheckpoint.set([packet.checkpoint, PROTO])
    for (const broken of [input.buffer, {}, Uint8Array.of(0xaa, 1), Uint8Array.of(1), shortInput,
      Uint8Array.of(packet.input, 2, ...input.subarray(2)), Uint8Array.of(...input, 0), reservedInput,
      Uint8Array.of(packet.command, PROTO, 1, 255)]) {
      expect(ingress(gate, 'known', broken, host, 0, wasm)).toBeUndefined()
    }
    for (const broken of [badSnapshot, badEvents, badCheckpoint])
      expect(ingress(gate, 'host', broken, client, 0, wasm)).toBeUndefined()
    expect(wasm).not.toHaveBeenCalled()
    expect(ingress(gate, 'known', input, host, 0, wasm)).toMatchObject({ slot: 4 })
    expect(wasm).toHaveBeenCalledExactlyOnceWith(4, input)
  })

  it('authorizes host and roster node IDs and checks that a ROSTER matches its sender', () => {
    const gate = new Protocol()
    const wasm = vi.fn()
    const events = Uint8Array.of(packet.events, PROTO, 1, 0, layout.eventKind.shot, 0, 255, 1, ...new Uint8Array(8))
    for (const bytes of [input, cmd]) expect(ingress(gate, 'imposter', bytes, host, 0, wasm)).toBeUndefined()
    for (const bytes of [events, welcome]) expect(ingress(gate, 'imposter', bytes, client, 0, wasm)).toBeUndefined()
    const members = [{ slot: 0, id: 'host', name: 'Host', team: 0, bot: false }] as const
    const roster = encodeControl(packet.roster, { epoch: 0, hostId: 'host', players: [...members] })
    expect(gate.receive('imposter', roster, { ...client, hostId: 'imposter' }, 0)).toBeUndefined()
    expect(gate.receive('host', roster, client, 0)).toMatchObject({ type: packet.roster })
    expect(wasm).not.toHaveBeenCalled()
    expect(ingress(gate, 'host', events, client, 0, wasm)).toMatchObject({ type: packet.events })
  })

  it('rejects malformed JSON and UTF-8 and sanitizes names before reading them', () => {
    const gate = new Protocol()
    const bad = (value: string) => Uint8Array.of(packet.join, PROTO, ...new TextEncoder().encode(value))
    expect(gate.receive('bad-json', bad('{unfinished'), host, 0)).toBeUndefined()
    expect(gate.receive('bad-utf8', Uint8Array.of(packet.join, 1, 34, 255, 34), host, 0)).toBeUndefined()
    expect(gate.receive('bad-field', bad('{"name":"Alice","hash":-1,"proto":1}'), host, 0)).toBeUndefined()
    expect(gate.receive('empty-name', encodeControl(packet.join, { name: '\u0000\u0085', hash: 1, proto: PROTO }), host, 0))
      .toBeUndefined()
    expect(gate.receive('new-peer', encodeControl(packet.join, {
      name: ' A\u0000li\u0085ce\u202e🐈1234567890extra', hash: 1, proto: PROTO,
    }), host, 0)).toEqual({ type: packet.join, body: { name: 'Alice🐈1234567890', hash: 1, proto: PROTO } })
  })

  it('limits INPUT, CMD, JOIN and controls independently for each peer and refills over time', () => {
    const gate = new Protocol()
    const wasm = vi.fn()
    for (const [bytes, rate] of [[input, 100], [cmd, 10], [join, 2]] as const) {
      for (let n = 0; n < rate; n++) expect(ingress(gate, 'known', bytes, host, 0, wasm)).toBeDefined()
      expect(ingress(gate, 'known', bytes, host, 0, wasm)).toBeUndefined()
      expect(ingress(gate, 'known', bytes, host, 1000 / rate, wasm)).toBeDefined()
    }
    expect(wasm).toHaveBeenCalledTimes(112)
    for (let n = 0; n < 5; n++) expect(gate.receive('host', welcome, client, 0)).toBeDefined()
    expect(gate.receive('host', welcome, client, 0)).toBeUndefined()
    expect(gate.receive('other', welcome, { ...client, hostId: 'other' }, 0)).toBeDefined()
  })
})
