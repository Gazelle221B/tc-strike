import { expect, it, vi } from 'vitest'
import { layout } from '../game/layout'
import { EventInbox, EventQueue } from '../net/eventQueue'
import { installLocalRelay, localRelayUrl } from '../net/localRelay'
import { RoomMeter, Samples } from '../net/metrics'
import { assertLoopbackRelay, localMistConfig, openLocalMist } from '../net/mistLocal'
import { seat } from '../net/mistNode'
import { discoveryKind, matchesFilter, RelayPeer } from '../net/nostrRelay'
import type { NostrEvent } from '../net/nostrRelay'
import { encodeControl, packet, PROTO, Protocol } from '../net/protocol'

const kinds = layout.eventKind
function record(kind: number) {
  const bytes = new Uint8Array(layout.event.size)
  bytes[layout.event.kind] = kind
  bytes[layout.event.slotA] = bytes[layout.event.slotB] = layout.none
  return bytes
}
const eventsPacket = () => {
  const bytes = new Uint8Array(4 + layout.event.size)
  bytes.set([packet.events, PROTO, 1, 0])
  bytes.set(record(kinds.shot), 4)
  return bytes
}

it('sends shots at once and lets ambient sounds wait for the next batch', () => {
  const queue = new EventQueue(true)
  queue.push(record(kinds.shot), 1000)
  expect(queue.take(1000)).toMatchObject({ count: 1, waitedMs: 0 })
  queue.push(record(kinds.footstep), 1010)
  expect(queue.take(1010)).toBeUndefined()
  // A hit takes the waiting footstep along, in the original order.
  queue.push(record(kinds.hitBody), 1020)
  const batch = queue.take(1020)
  expect(batch).toMatchObject({ count: 2, waitedMs: 10 })
  expect(batch?.records[layout.event.kind]).toBe(kinds.footstep)
  queue.push(record(kinds.footstep), 1030)
  expect(queue.take(1069)).toBeUndefined()
  expect(queue.take(1070)?.count).toBe(1)
})

it.each([[true, 40], [false, 5]])('never exceeds what the receiver accepts (fast: %s)', (fast, limit) => {
  const queue = new EventQueue(fast)
  const receiver = new Protocol()
  const slots = new Map([['host', 0]])
  const at: number[] = []
  let events = 0
  for (let now = 0; now < 10_000; now += 1000 / 64) {
    queue.push(record(kinds.shot), now)
    const batch = queue.take(now)
    if (!batch) continue
    events += batch.count
    at.push(now)
    if (fast) expect(receiver.receive('host', eventsPacket(), { role: 'client', hostId: 'host', slots }, now)).toBeDefined()
  }
  for (const start of at) expect(at.filter((t) => t >= start && t < start + 1000).length).toBeLessThanOrEqual(limit + 2)
  // An old receiver refills 5 tokens per second and holds at most 5.
  let tokens = limit
  let last = 0
  for (const now of at) {
    tokens = Math.min(limit, tokens + (now - last) * limit / 1000) - 1
    last = now
    expect(tokens).toBeGreaterThanOrEqual(-1e-6)
  }
  expect(events + queue.length).toBe(640)
  expect(queue.length).toBeLessThan(32)
})

it('splits a backlog into packets the protocol accepts', () => {
  const queue = new EventQueue(true)
  for (let i = 0; i < 40; i++) queue.push(record(kinds.shot), 0)
  expect(queue.take(0)?.count).toBe(32)
  expect(queue.length).toBe(8)
  expect(queue.take(0)?.count).toBe(8)
})

it('waits for a matching snapshot and drops previous-round records across tick wrap and migration', () => {
  const received: number[] = []
  const inbox = new EventInbox(bytes => received.push(...bytes))
  const event = (kind: number, tick: number) => {
    const bytes = record(kind)
    bytes[layout.event.slotA] = 1
    if (kind === kinds.reveal) bytes[layout.event.slotB] = 3
    new DataView(bytes.buffer).setUint16(layout.event.tickLo, tick, true)
    return bytes
  }
  const anchor = event(kinds.anchor, 65532)
  const disarm = event(kinds.disarm, 65538)
  inbox.receive(anchor)
  inbox.checkpoint(65530, 4)
  inbox.snapshot(65531, 4, layout.phase.buy)
  inbox.receive(disarm)
  expect(received).toEqual([])
  inbox.snapshot(65540, 4, layout.phase.live)
  inbox.receive(anchor)
  expect(received).toEqual([...anchor, ...disarm])
  received.length = 0
  inbox.snapshot(65545, 5, layout.phase.buy)
  inbox.receive(event(kinds.reveal, 65539))
  inbox.snapshot(65551, 5, layout.phase.live)
  expect(received).toEqual([])
  inbox.checkpoint(65544, 5)
  const next = event(kinds.anchor, 65552)
  inbox.receive(Uint8Array.of(...anchor, ...next, ...disarm))
  expect(received).toEqual([...next])
  inbox.reset()
  inbox.snapshot(65553, 5, layout.phase.live)
  inbox.checkpoint(65544, 5)
  inbox.receive(next)
  expect(received).toEqual([...next, ...next])
})

it('counts rate-limited and invalid messages apart', () => {
  const drops = { rateLimited: 0, invalid: 0 }
  const protocol = new Protocol(drops)
  const authority = { role: 'client' as const, hostId: 'host', slots: new Map([['host', 0]]) }
  for (let i = 0; i < 42; i++) protocol.receive('host', eventsPacket(), authority, 0)
  expect(drops).toEqual({ rateLimited: 2, invalid: 0 })
  protocol.receive('stranger', eventsPacket(), authority, 0)
  protocol.receive('host', Uint8Array.of(packet.welcome, PROTO, 1, 2), authority, 0)
  expect(drops).toEqual({ rateLimited: 2, invalid: 2 })
})

it('negotiates fast events without breaking older builds', () => {
  const join = (body: object) => new Protocol().receive('peer',
    encodeControl(packet.join, { name: 'A', hash: 1, proto: PROTO, ...body }), { role: 'host', slots: new Map() }, 0)
  expect(join({})).toEqual({ type: packet.join, body: { name: 'A', hash: 1, proto: PROTO } })
  expect(join({ fastEvents: true })).toMatchObject({ body: { fastEvents: true } })
  expect(join({ fastEvents: 'yes' })).toEqual({ type: packet.join, body: { name: 'A', hash: 1, proto: PROTO } })
})

it('summarizes samples, snapshot gaps and migrations', () => {
  const samples = new Samples(4)
  expect(samples.summary()).toBeUndefined()
  for (const value of [100, 1, 2, 3, 4]) samples.add(value)
  expect(samples.summary()).toEqual({ count: 5, last: 4, mean: 2.5, p50: 2, p95: 4, max: 4 })

  const meter = new RoomMeter(100)
  meter.mark('hostMs', 150)
  meter.mark('hostMs', 900)
  meter.snapshot(10, 200, 2)
  meter.snapshot(12, 231, 2)
  meter.snapshot(18, 325, 2)
  meter.snapshot(undefined, 330, 2)
  meter.hostLost('a', 400)
  meter.snapshot(2, 460, 2)
  meter.followed('b', 1, 460)
  meter.followed('b', 1, 500)
  const report = meter.report(500, 3, 1.5)
  expect(report.acquisition).toEqual({ hostMs: 50, playableMs: 100 })
  expect(report.snapshots).toMatchObject({ applied: 4, refused: 1, missed: 2, ageMs: 40, gapMs: { count: 2, max: 94 } })
  expect(report.migrations).toEqual([{ from: 'a', to: 'b', epoch: 1, role: 'client', detectMs: 75, recoverMs: 60, superseded: [] }])
  expect(report).toMatchObject({ sessionMs: 400, linkRttMs: 1.5, events: { queued: 3 } })
})

it('gives every node its own fixed seat inside the area of interest', () => {
  const ids = Array.from({ length: 200 }, (_, i) => 'lab-' + i)
  expect(new Set(ids.map((id) => seat(id).join())).size).toBe(ids.length)
  for (const id of ids) {
    expect(seat(id)).toEqual(seat(id))
    for (const value of seat(id)) expect(Math.abs(value)).toBeLessThanOrEqual(32)
  }
})

it('configures local demos without any address outside this machine', () => {
  for (const url of ['ws://127.0.0.1:7777', 'ws://localhost:1', 'ws://[::1]:1']) expect(() => assertLoopbackRelay(url)).not.toThrow()
  for (const url of ['wss://relay.example', 'ws://192.168.0.2:7777', 'ws://127.0.0.1.example', 'http://127.0.0.1'])
    expect(() => assertLoopbackRelay(url)).toThrow()
  expect(() => openLocalMist({ session: 's', relayUrl: 'wss://relay.example' })).toThrow()
  expect(() => openLocalMist({ session: '' })).toThrow()
  const config = localMistConfig('s', localRelayUrl('s'))
  expect(config.iceServers).toEqual([])
  expect(config.signaling.nostr.relays).toEqual(['ws://mist-local.invalid/s'])
})

const event = (over: Partial<NostrEvent> = {}): NostrEvent =>
  ({ id: 'e', pubkey: 'p', created_at: 10, kind: 25050, tags: [['r', 'room']], content: '', sig: 's', ...over })

it('matches NIP-01 filters', () => {
  expect(matchesFilter({}, event())).toBe(true)
  expect(matchesFilter({ kinds: [25050], authors: ['p'], ids: ['e'], '#r': ['room'], since: 10, until: 10 }, event())).toBe(true)
  for (const filter of [{ kinds: [1] }, { authors: ['x'] }, { ids: ['x'] }, { '#r': ['x'] }, { '#p': ['room'] }, { since: 11 }, { until: 9 }])
    expect(matchesFilter(filter, event())).toBe(false)
})

it('relays events to matching subscriptions and survives malformed frames', () => {
  const frames: unknown[][] = []
  const published: NostrEvent[] = []
  const subscribed = vi.fn()
  const peer = new RelayPeer((frame) => frames.push(JSON.parse(frame) as unknown[]), (e) => published.push(e), subscribed)
  peer.receive(JSON.stringify(['REQ', 'sub', { kinds: [25050] }]))
  expect(subscribed).toHaveBeenCalledOnce()
  expect(frames.pop()).toEqual(['EOSE', 'sub'])
  peer.receive(JSON.stringify(['EVENT', event()]))
  expect(frames.pop()).toEqual(['OK', 'e', true, ''])
  expect(published).toHaveLength(1)
  expect(peer.announcement).toBeUndefined()
  peer.receive(JSON.stringify(['EVENT', event({ kind: discoveryKind })]))
  expect(peer.announcement?.kind).toBe(discoveryKind)
  frames.length = 0
  peer.deliver(event())
  peer.deliver(event({ kind: 1 }))
  expect(frames).toEqual([['EVENT', 'sub', event()]])
  peer.receive(JSON.stringify(['CLOSE', 'sub']))
  peer.deliver(event())
  expect(frames).toHaveLength(1)
  for (const frame of ['{', '{}', '["EVENT",{}]', '["NOPE"]']) {
    peer.receive(frame)
    expect(frames.pop()?.[0]).toBe('NOTICE')
  }
  expect(published).toHaveLength(2)
})

it('routes only its own address to the in-page relay and replays announcements to newcomers', async () => {
  const native = vi.fn()
  vi.stubGlobal('WebSocket', class { constructor(url: string) { native(url) } })
  vi.stubGlobal('CloseEvent', class extends Event {})
  const uninstall = installLocalRelay()
  try {
    const connect = async (session: string) => {
      const socket = new WebSocket(localRelayUrl(session))
      const frames: unknown[][] = []
      socket.onmessage = ({ data }) => { frames.push(JSON.parse(data as string) as unknown[]) }
      await new Promise((done) => { socket.onopen = done })
      return { socket, frames, events: () => frames.filter((f) => f[0] === 'EVENT') }
    }
    const first = await connect('one')
    first.socket.send(JSON.stringify(['EVENT', event({ kind: discoveryKind })]))
    const late = await connect('one')
    const other = await connect('two')
    for (const { socket } of [late, other]) socket.send(JSON.stringify(['REQ', 'x', { kinds: [discoveryKind] }]))
    await vi.waitFor(() => expect(late.events()).toHaveLength(1))
    // Someone who left is no longer announced.
    first.socket.close()
    const last = await connect('one')
    last.socket.send(JSON.stringify(['REQ', 'x', { kinds: [discoveryKind] }]))
    await new Promise((done) => setTimeout(done, 50))
    expect(last.events()).toHaveLength(0)
    expect(other.events()).toHaveLength(0)
    expect(native).not.toHaveBeenCalled()
    new WebSocket('ws://elsewhere.invalid/')
    expect(native).toHaveBeenCalledWith('ws://elsewhere.invalid/')
    for (const { socket } of [late, other, last]) socket.close()
    await Promise.resolve()
  } finally {
    uninstall()
    vi.unstubAllGlobals()
  }
})
