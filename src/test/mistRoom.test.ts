import { readFileSync } from 'node:fs'
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistlib-web'
import { afterEach, expect, it } from 'vitest'
import paramsJson from '../../crates/cs-core/params/default.json?raw'
import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'
import { encodeInput, quantizePitch } from '../game/input'
import { decodeEvents, decodeView, layout } from '../game/layout'
import { Game, initSync } from '../game/pkg/cs_core.js'
import type { MistListener } from '../net/mistNode'
import { packet } from '../net/protocol'
import { initialRoom, Room } from '../net/room'
import type { OpenOptions } from '../net/room'

const { memory } = initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })
const seed = 42
const code = 'MYSTY'
interface Peer { readonly id: string; dead: boolean; step(): void; dispose(): void }

/** An in-memory network with virtual time, like mistlib with a new node ID after each departure. */
class Net {
  constructor(private readonly map = mapJson, private readonly operations = false, private readonly params = paramsJson) {}
  now = 0
  rejectConnect = false
  readonly sent: { from: string; to?: string; bytes: Uint8Array }[] = []
  lose: (from: string, to: string, type: number, bytes: Uint8Array) => boolean = () => false
  /** Milliseconds that a message is late. Later ones overtake it, like on mistlib's unordered channel. */
  delay: (from: string, to: string, bytes: Uint8Array) => number = () => 0
  private late: { at: number; deliver: () => void }[] = []
  private readonly nodes = new Map<string, { receive: MistListener; room: string }>()
  private readonly queue: (() => void)[] = []
  private readonly peers: Peer[] = []

  drain() { while (this.queue.length) this.queue.shift()!() }

  async run(ms: number) {
    for (const end = this.now + ms; this.now < end; this.now += 1000 / 64) {
      for (const peer of this.peers) peer.step()
      const due = this.late.filter(({ at }) => at <= this.now)
      this.late = this.late.filter(({ at }) => at > this.now)
      for (const { deliver } of due) deliver()
      this.drain()
      await Promise.resolve()
    }
  }

  signal(type: number, from: string, to: string, payload: Uint8Array | null = null) {
    this.nodes.get(to)?.receive(type, from, payload, 'tc-strike:v1:' + code)
  }

  /** The machine disappears without a goodbye. */
  crash(peer: Peer) {
    const id = peer.id
    peer.dead = true
    this.nodes.delete(id)
    for (const other of [...this.nodes.keys()]) this.signal(EVENT_PEER_DISCONNECTED, id, other)
  }

  peer(name: string) {
    const net = this
    let game = new Game(net.params, net.map, seed, 0)
    if (net.operations) game.set_operations(true)
    let slot = 0
    let count = 0
    let client = false
    let listener: MistListener = () => {}
    const start = (value: number, mode: number, own: number) => {
      game.free()
      game = new Game(net.params, net.map, value, mode)
      if (!mode && net.operations) game.set_operations(true)
      slot = own
      client = mode === 1
      return game
    }
    const solo = () => {
      game.set_solo(true)
      for (let s = 0; s < 6; s++) game.set_slot(s, Number(s >= 3), s ? 2 : 1, 1)
    }
    solo()
    const peer = {
      info: initialRoom, dead: false, inputs: 0, events: [] as number[],
      records: [] as number[],
      commands: [] as number[],
      refuseHosting: false,
      get game() { return game },
      get id() { return name + '-' + count },
      step() {
        if (peer.dead) return
        room.update(net.now)
        if (peer.info.status !== 'host') return
        game.tick()
        const records = peer.emit.shift() ?? (net.operations ? game.take_events() : new Uint8Array())
        const buy = decodeEvents(records).some(e => e.kind === layout.eventKind.phaseChange && e.arg === layout.phase.buy)
        room.hostStep(game.view_tick(), records, buy, net.now)
      },
      emit: [] as Uint8Array[],
      input(seq: number, buttons = 0, yaw = 32768, pitch = 0) {
        const cmd = new Uint8Array(layout.input.size)
        encodeInput({ seq, buttons, yaw, pitch, weaponSel: 0, viewTick: game.view_tick() }, cmd)
        room.sendInput(game.local_input(cmd), seq, net.now)
      },
      open: (options?: OpenOptions) => room.open(code, options),
      get room() { return room },
      dispose() { room.dispose(); game.free() },
    }
    const room = new Room({
      hash: game.content_hash(), name: () => name,
      view: () => {
        game.view(slot, 1)
        return decodeView(new DataView(memory.buffer, game.view_ptr(), game.view_len()))
      },
      possess: (s, team, bot) => {
        if (!bot) game.set_online()
        return game.set_slot(s, team, bot ? 2 : 1, 1)
      },
      snapshot: (s) => game.snapshot(s), checkpoint: () => game.checkpoint(),
      operations: () => game.operations(),
      input: (s, bytes) => { peer.inputs++; game.push_input(s, bytes) },
      command: (s, kind, arg) => { peer.commands.push(kind); game.command(s, kind, arg) },
      applySnapshot: (bytes) => client && game.apply_snapshot(bytes),
      events: (bytes) => {
        peer.records.push(...bytes)
        peer.events.push(...decodeEvents(bytes).map(e => e.kind))
      },
      becomeClient: (s, value) => { start(value, 1, s) },
      becomeHost: (s, value, epoch, members, checkpoint) => {
        start(value, 0, s)
        if (peer.refuseHosting || (checkpoint && !game.resume(checkpoint))) return false
        game.set_epoch(epoch)
        game.set_online()
        return members.every((p) => game.set_slot(p.slot, p.team, p.bot ? 2 : 1, 1))
      },
      fallback: () => { start(seed, 0, 0); solo() },
    }, seed, (info) => { peer.info = info }, {
      now: () => net.now, wallTime: () => 1000 + Math.floor(net.now), linkRtt: () => 7,
      transport: { engine: 'custom', signaling: 'none' },
      subscribe: (receive) => { listener = receive; return () => { listener = () => {} } },
      connect: async () => {
        if (net.rejectConnect) throw new Error('Offline')
        const id = peer.id
        return { id, node: {
          joinRoomAsync: async (joined) => {
            const others = [...net.nodes.keys()]
            net.nodes.set(id, { receive: (...args) => listener(...args), room: joined })
            net.queue.push(() => {
              for (const other of others) {
                net.signal(EVENT_PEER_CONNECTED, id, other)
                net.signal(EVENT_PEER_CONNECTED, other, id)
              }
            })
          },
          leaveRoomAsync: async () => {
            count++
            net.drain()
            net.nodes.delete(id)
            for (const other of [...net.nodes.keys()]) net.signal(EVENT_PEER_DISCONNECTED, id, other)
          },
          updatePosition: () => {},
          sendMessage: (to, data, delivery, joined) => {
            const bytes = (data as Uint8Array).slice()
            if (bytes[0] === packet.events) expect(delivery).toBe(DELIVERY_RELIABLE)
            net.sent.push({ from: id, to: to ?? undefined, bytes })
            for (const [other, { room: at }] of net.nodes)
              if (other !== id && (!to || to === other) && at === joined && !net.lose(id, other, bytes[0], bytes)) {
                const deliver = () => net.nodes.get(other)?.receive(EVENT_RAW, id, bytes, joined)
                const wait = net.delay(id, other, bytes)
                if (wait) net.late.push({ at: net.now + wait, deliver })
                else net.queue.push(deliver)
              }
          },
        } }
      },
    })
    net.peers.push(peer)
    opened.push(peer)
    return peer
  }
}

const opened: Peer[] = []
afterEach(() => { for (const peer of opened.splice(0)) peer.dispose() })

async function match(names: string[], net = new Net()) {
  const [host, ...clients] = names.map((name) => net.peer(name))
  await host.open({ as: 'host' })
  for (const client of clients) await client.open({ as: 'client', hostId: host.id })
  await net.run(300)
  expect(host.info.status).toBe('host')
  for (const client of clients) expect(client.info).toMatchObject({ status: 'client', humans: names.length, hostId: host.id })
  return { net, host, clients }
}

it('starts offline, opens directly and reports what it measured', async () => {
  const net = new Net()
  const alone = net.peer('alone')
  expect(alone.info.status).toBe('offline')
  await net.run(5000)
  expect(net.sent).toHaveLength(0)
  expect(alone.room.metrics().acquisition).toEqual({})

  const { net: busy, host, clients: [guest] } = await match(['host', 'guest'])
  const { acquisition } = guest.room.metrics()
  // Far below the 2.5 s discovery window of a normal join.
  expect(acquisition.playableMs).toBeLessThan(300)
  expect(acquisition.hostMs).toBeLessThanOrEqual(acquisition.welcomeMs!)
  expect(acquisition.welcomeMs).toBeLessThanOrEqual(acquisition.playableMs!)
  guest.input(1)
  await busy.run(200)
  const metrics = guest.room.metrics()
  expect(metrics.inputs).toEqual({ sent: 1, acked: 1 })
  expect(metrics.ackRttMs?.count).toBe(1)
  expect(metrics.linkRttMs).toBe(7)
  expect(metrics.snapshots).toMatchObject({ refused: 0, missed: 0 })
  expect(metrics.drops.rateLimited).toBe(0)
  const received = busy.sent.filter((m) => m.from === host.id && (!m.to || m.to === guest.id))
  expect(metrics.payload.received.messages).toBeGreaterThan(5)
  expect(metrics.payload.received.messages).toBeLessThanOrEqual(received.length)
  expect(host.room.metrics().linkRttMs).toBeUndefined()
  expect(guest.info).toMatchObject({ selfId: guest.id, epoch: 0, transport: { engine: 'custom' } })
})

it('delivers a shot within one tick instead of the former 200 ms', async () => {
  const { net, host, clients: [guest] } = await match(['host', 'guest'])
  const shot = new Uint8Array(layout.event.size)
  shot[layout.event.kind] = layout.eventKind.shot
  shot[layout.event.slotB] = layout.none
  for (let i = 0; i < 5; i++) {
    host.emit.push(shot)
    await net.run(1000 / 64)
    expect(guest.events).toHaveLength(i + 1)
    await net.run(150)
  }
  expect(host.room.metrics().events).toMatchObject({ sent: 5, sentBatches: 5, queued: 0 })
  expect(guest.room.metrics().events).toMatchObject({ received: 5, stale: 0 })
})

it('routes real host gadgets, restricts contact reports and restores spent charges after a missed join batch', async () => {
  // Spawn a defender four metres in front of an attacker. Both can reach the same anchor.
  const map = JSON.parse(mapJson)
  map.spawns.def[0] = [-2, 18]
  const { net, host, clients } = await match(['host', 'owner', 'target', 'ally', 'other', 'ally2'],
    new Net(JSON.stringify(map), true))
  const [owner, target, ally, other, ally2] = clients
  expect(clients.map(c => c.info.localSlot)).toEqual([3, 1, 4, 2, 5])
  const { buttons: b, eventKind: k } = layout
  const records = (peer: typeof owner) => decodeEvents(Uint8Array.from(peer.records))
  const charges = (peer: typeof owner) => records(peer).filter(e => e.kind >= k.scan && e.kind <= k.disarm && e.kind !== k.reveal)
  host.game.command(0, 2, 0)
  for (const c of clients) c.room.sendCommand(2, 0)
  await net.run(100)
  for (const [index, button] of [b.scan, b.veil, b.anchor].entries()) {
    owner.input(index + 1, button)
    await net.run(80)
  }
  expect(decodeEvents(host.game.operations()).map(e => e.kind)).toEqual([k.scan, k.veil, k.anchor])
  await net.run(550)
  target.input(1, b.jump, 0)
  await net.run(950)
  for (const c of [owner, ally, ally2, target]) {
    expect(records(c)).toContainEqual(expect.objectContaining({ kind: k.reveal, slotA: 3, slotB: 1 }))
  }
  expect(other.events).not.toContain(k.reveal)
  expect(net.sent.some(m => m.bytes[0] === packet.events && (!m.to || m.to === other.id) &&
    decodeEvents(m.bytes.subarray(4)).some(e => e.kind === k.reveal))).toBe(false)

  target.input(2, b.fire, 0, quantizePitch(-Math.atan2(1.62 - 0.2, 2)))
  await net.run(150)
  const history = decodeEvents(host.game.operations())
  expect(history.map(e => e.kind)).toEqual([k.scan, k.veil, k.anchor, k.disarm])
  expect(history[3]).toMatchObject({ slotA: 3, slotB: 1 })
  for (const c of clients) expect(charges(c)).toEqual(history)

  // Let both timed charges expire. The new occupant still inherits the slot's spent charges.
  for (let i = 0; i < 6; i++) {
    for (const c of clients) c.input(10 + i)
    await net.run(1000)
  }
  await owner.room.disconnect()
  const late = net.peer('late')
  let dropped = false
  net.lose = (_from, to, type) => {
    if (to !== late.id || type !== packet.events || dropped) return false
    dropped = true
    return true
  }
  await late.open({ as: 'client', hostId: host.id })
  await net.run(2200)
  expect(dropped).toBe(true)
  expect(late.info).toMatchObject({ localSlot: 3, epoch: 0, status: 'client' })
  expect(charges(late)).toEqual(history)
  expect(late.events).not.toContain(k.reveal)
  expect(charges(other)).toEqual(history)
  expect(late.room.metrics().drops.rateLimited).toBe(0)
})

it('restarts operations at migration and sends late joiners only the new epoch', async () => {
  const { host, clients: [owner, next], net } = await match(['host', 'owner', 'next'], new Net(mapJson, true))
  const { eventKind: k, buttons: b } = layout
  host.game.command(0, 2, 0)
  owner.room.sendCommand(2, 0)
  next.room.sendCommand(2, 0)
  await net.run(100)
  owner.input(1, b.anchor)
  await net.run(100)
  const old = host.game.operations()
  expect(decodeEvents(old)).toContainEqual(expect.objectContaining({ kind: k.anchor, slotA: 3 }))
  net.crash(host)
  await net.run(250)
  expect(next.info).toMatchObject({ status: 'host', epoch: 1 })
  expect(next.game.operations()).toHaveLength(0)
  next.game.command(next.info.localSlot, 2, 0)
  owner.room.sendCommand(2, 0)
  await net.run(100)
  owner.input(1, b.veil)
  await net.run(100)
  const current = decodeEvents(next.game.operations())
  expect(current).toContainEqual(expect.objectContaining({ kind: k.veil, slotA: 3 }))
  const late = net.peer('late')
  await late.open({ as: 'client', hostId: next.id })
  await net.run(350)
  expect(late.info).toMatchObject({ status: 'client', epoch: 1 })
  expect(net.sent.filter(m => m.to === late.id && m.bytes[0] === packet.events).map(m => m.bytes[3])).toContain(1)
  net.signal(EVENT_RAW, next.id, late.id, Uint8Array.of(packet.events, layout.proto, old.length / layout.event.size, 0, ...old))
  expect(late.room.metrics().events.stale).toBe(old.length / layout.event.size)
  expect(decodeEvents(Uint8Array.from(late.records)).filter(e => e.slotA === 3 && e.kind >= k.scan && e.kind <= k.disarm))
    .toEqual(current.filter(e => e.slotA === 3))
})

it('returns to offline on disconnect, frees the slot and can come back', async () => {
  const { net, host, clients: [guest] } = await match(['host', 'guest'])
  const before = guest.id
  await guest.room.disconnect()
  await net.run(100)
  expect(guest.info).toMatchObject({ status: 'offline', humans: 1, localSlot: 0 })
  expect(guest.info.code).toBeUndefined()
  expect(host.info.humans).toBe(1)
  const sent = net.sent.filter((m) => m.from === before).length
  await net.run(3000)
  expect(net.sent.filter((m) => m.from === before)).toHaveLength(sent)
  await guest.open({ as: 'client', hostId: host.id })
  await net.run(300)
  expect(guest.id).not.toBe(before)
  expect(guest.info).toMatchObject({ status: 'client', humans: 2 })
})

it('resets a host returning to practice even after the last guest has already left', async () => {
  const { net, host, clients: [guest] } = await match(['host', 'guest'])
  await net.run(500)
  await guest.room.disconnect()
  await net.run(150)
  expect(host.info.humans).toBe(1)
  expect(host.game.view_tick()).toBeGreaterThan(20)
  await host.room.disconnect()
  expect(host.info.status).toBe('offline')
  expect(host.game.view_tick()).toBe(0)
})

it('reports host connection failure and can retry from the same lobby', async () => {
  const net = new Net()
  const host = net.peer('host')
  net.rejectConnect = true
  await host.open({ as: 'host' })
  expect(host.info).toMatchObject({ status: 'error', message: expect.stringContaining('create the room') })
  net.rejectConnect = false
  await host.open({ as: 'host' })
  expect(host.info.status).toBe('host')
  expect(host.info.message).toBeUndefined()
})

it('ignores a join that disconnect overtook', async () => {
  const { net, host } = await match(['host', 'guest'])
  const late = net.peer('late')
  const opening = late.open({ as: 'client', hostId: host.id })
  const closing = late.room.disconnect()
  await Promise.all([opening, closing])
  await net.run(500)
  expect(late.info.status).toBe('offline')
  expect(host.info.humans).toBe(2)
})

it('repairs a lost JOIN, WELCOME and ROSTER', async () => {
  for (const lost of [packet.join, packet.welcome, packet.roster]) {
    const net = new Net()
    const host = net.peer('host')
    const guest = net.peer('guest')
    let left = 1
    net.lose = (_from, _to, type) => type === lost && left-- > 0
    await host.open({ as: 'host' })
    await guest.open({ as: 'client', hostId: host.id })
    await net.run(2500)
    expect(guest.info, 'lost ' + lost).toMatchObject({ status: 'client', humans: 2 })
    expect(guest.info.members).toEqual(host.info.members)
  }
})

it('accepts restarted input numbers when the same node joins again', async () => {
  const { net, host, clients: [guest] } = await match(['host', 'guest'])
  guest.input(5000)
  await net.run(200)
  expect(guest.room.metrics().inputs.acked).toBe(1)
  // The host has not noticed the reload yet, so the slot still belongs to this ID.
  const slot = guest.info.localSlot
  const reloaded = net.peer('guest')
  guest.dead = true
  await reloaded.open({ as: 'client', hostId: host.id })
  await net.run(300)
  expect(reloaded.info).toMatchObject({ status: 'client', localSlot: slot, humans: 2 })
  reloaded.input(1)
  await net.run(200)
  expect(reloaded.room.metrics().inputs).toEqual({ sent: 1, acked: 1 })
})

it('moves the match to the next player and measures the outage', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c'])
  const lost = host.id
  net.crash(host)
  await net.run(200)
  const next = clients.find((p) => p.info.status === 'host')!
  const follower = clients.find((p) => p !== next)!
  // Hosting alone proves nothing. The survivor has to play here first.
  expect(next.room.metrics()).toMatchObject({ migrations: [], recovery: { from: lost, tentative: { to: next.id, epoch: 1 } } })
  follower.input(1)
  await net.run(50)
  expect(next.room.metrics().recovery).toBeUndefined()
  expect(next.room.metrics().migrations[0].convergedMs).toBeGreaterThan(next.room.metrics().migrations[0].recoverMs)
  expect(follower.info).toMatchObject({ status: 'client', hostId: next.id, epoch: 1, humans: 2 })
  expect(follower.room.metrics().migrations).toEqual([expect.objectContaining({ from: lost, to: next.id, epoch: 1, role: 'client' })])
  expect(follower.room.metrics().migrations[0].recoverMs).toBeLessThan(150)
  expect(next.room.metrics().migrations).toMatchObject([{ from: lost, to: next.id, role: 'host' }])
})

it('repeats the first beacon of a new host quickly', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c'])
  let left = 1
  net.lose = (from, _to, type) => type === packet.beacon && from !== host.id && left-- > 0
  net.crash(host)
  await net.run(400)
  expect(clients.map((p) => p.info.status).sort()).toEqual(['client', 'host'])
})

it('follows a successor early when nobody reported the lost host', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c'])
  const [first, second] = [...clients].sort((a, b) => a.info.localSlot - b.info.localSlot)
  host.dead = true
  net.signal(EVENT_PEER_DISCONNECTED, host.id, first.id)
  await net.run(100)
  expect(first.info.status).toBe('host')
  // One claim is not enough while the host was heard a moment ago.
  expect(second.info.hostId).toBe(host.id)
  await net.run(700)
  expect(second.info).toMatchObject({ status: 'client', hostId: first.id, epoch: 1 })
})

it('keeps its host when a teammate alone lost it, and takes the teammate back', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c'])
  const [first, second] = [...clients].sort((a, b) => a.info.localSlot - b.info.localSlot)
  net.signal(EVENT_PEER_DISCONNECTED, host.id, first.id)
  for (let seq = 1; seq < 500; seq++) {
    second.input(seq)
    await net.run(1000 / 64)
    expect(second.info).toMatchObject({ status: 'client', hostId: host.id, epoch: 0 })
  }
  expect(first.info).toMatchObject({ status: 'client', hostId: host.id, epoch: 0, humans: 3 })
  expect(host.info).toMatchObject({ status: 'host', humans: 3 })
})

it('gives up the match when more than one player lost the host', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c', 'd'])
  const [first, second, third] = [...clients].sort((a, b) => a.info.localSlot - b.info.localSlot)
  for (const peer of [second, first]) net.signal(EVENT_PEER_DISCONNECTED, host.id, peer.id)
  for (let seq = 1; seq < 200; seq++) {
    for (const peer of [second, third]) peer.input(seq)
    await net.run(1000 / 64)
  }
  for (const peer of [host, second, third]) expect(peer.info).toMatchObject({ status: 'client', hostId: first.id, epoch: 1, humans: 4 })
})

/** Six rounds of three seconds each, with a change of sides after the second. */
const shortMatch = () => {
  const params = JSON.parse(paramsJson)
  Object.assign(params.round, { buySec: 1, firstBuySec: 1, liveSec: 1, roundEndSec: 1, sideSwapAfter: 2 })
  return new Net(mapJson, true, JSON.stringify(params))
}
const teams = (peer: { info: typeof initialRoom }) => peer.info.members.map((m) => m.team)
const people = (peer: { info: typeof initialRoom }) => peer.info.members.map((m) => m.bot ? '' : m.id)
const header = (peer: { game: Game; info: typeof initialRoom }) => {
  peer.game.view(peer.info.localSlot, 1)
  return decodeView(new DataView(memory.buffer, peer.game.view_ptr(), peer.game.view_len())).header
}
/** Everything a checkpoint says about the players except who controls them. */
const savings = (checkpoint: Uint8Array) => Array.from({ length: checkpoint[2] }, (_, i) => {
  const row = [...checkpoint.subarray(24 + 18 * i, 42 + 18 * i)]
  return [row[0], row[1], ...row.slice(4)]
})
const first = [0, 0, 0, 1, 1, 1], swapped = [1, 1, 1, 0, 0, 0]

it.each(['checkpoint', 'roster'] as const)('survives a host crash at halftime when the new %s is lost', async (lost) => {
  const net = shortMatch()
  const { host, clients } = await match(['host', 'b', 'c'], net)
  let saved = host.game.checkpoint()
  const lostId = host.id
  net.lose = (from, _to, type) => from === lostId && type === packet[lost] && host.game.checkpoint()[16] === 3
  for (let seq = 1; header(host).roundNo < 3; seq++) {
    saved = host.game.checkpoint()
    for (const c of clients) c.input(seq)
    await net.run(1000 / 64)
    expect(seq).toBeLessThan(2000)
  }
  await net.run(50)
  expect(saved[16]).toBe(2)
  // This is the mismatch: the two messages describe different halves.
  for (const c of clients) expect(teams(c)).toEqual(lost === 'checkpoint' ? swapped : first)
  const expected = lost === 'checkpoint' ? saved : host.game.checkpoint()
  const before = people(clients[0])
  net.crash(host)
  await net.run(300)

  const next = clients.find((p) => p.info.status === 'host')!
  const follower = clients.find((p) => p !== next)!
  expect(follower.info).toMatchObject({ status: 'client', hostId: next.id, epoch: 1, humans: 2 })
  expect(follower.info.members).toEqual(next.info.members)
  expect(teams(next)).toEqual(lost === 'checkpoint' ? first : swapped)
  expect(people(next)).toEqual(before.map((id) => id === lostId ? '' : id))
  const { roundNo, scoreAtk, scoreDef } = header(next)
  expect([roundNo, scoreAtk, scoreDef]).toEqual([...expected.subarray(16, 19)])
  expect(savings(next.game.checkpoint())).toEqual(savings(expected))
  expect(next.game.operations()).toHaveLength(0)
  expect(header(follower)).toMatchObject({ roundNo, epoch: 1 })
})

it('keeps the score when the next host also crashes before its first checkpoint', async () => {
  const net = shortMatch()
  const { host, clients } = await match(['host', 'b', 'c'], net)
  for (let seq = 1; header(host).roundNo < 2; seq++) {
    for (const c of clients) c.input(seq)
    await net.run(1000 / 64)
  }
  await net.run(50)
  const saved = host.game.checkpoint()
  net.lose = (_from, _to, type) => type === packet.checkpoint
  net.crash(host)
  await net.run(200)
  const next = clients.find((p) => p.info.status === 'host')!
  const last = clients.find((p) => p !== next)!
  net.crash(next)
  await net.run(200)
  expect(last.info).toMatchObject({ status: 'host', epoch: 2, humans: 1 })
  expect(savings(last.game.checkpoint())).toEqual(savings(saved))
  expect([...last.game.checkpoint().subarray(16, 19)]).toEqual([...saved.subarray(16, 19)])
})

it('leaves with a message when the match cannot be restored, so the next player takes over', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c'])
  const [one, two] = [...clients].sort((a, b) => a.info.localSlot - b.info.localSlot)
  one.refuseHosting = true
  net.crash(host)
  await net.run(100)
  expect(one.info).toMatchObject({ status: 'error', humans: 1, message: expect.stringContaining('could not be restored') })
  await net.run(2200)
  expect(two.info).toMatchObject({ status: 'host', epoch: 1 })
})

it('reports one final host when two players claim the match, and keeps the losing claim apart', async () => {
  const { net, host, clients } = await match(['host', 'b', 'c'])
  const [winner, loser] = [...clients].sort((a, b) => a.info.localSlot - b.info.localSlot)
  const lost = host.id
  net.lose = (from, to, type) => type === packet.beacon && from === winner.id && to === loser.id && net.now < rejoined
  const rejoined = net.now + 2200
  net.crash(host)
  await net.run(2100)
  expect([winner.info.status, loser.info.status]).toEqual(['host', 'host'])
  expect(loser.room.metrics()).toMatchObject({ migrations: [], recovery: { tentative: { to: loser.id, epoch: 1 } } })
  expect(winner.room.metrics()).toMatchObject({ migrations: [], recovery: { tentative: { to: winner.id, epoch: 1 } } })
  for (let seq = 1; seq < 80; seq++) {
    if (loser.info.status === 'client') loser.input(seq)
    await net.run(1000 / 64)
  }
  const [a, b] = [winner, loser].map((p) => p.room.metrics())
  expect([a.recovery, b.recovery]).toEqual([undefined, undefined])
  expect(a.migrations).toMatchObject([{ from: lost, to: winner.id, epoch: 1, role: 'host', superseded: [] }])
  expect(b.migrations).toMatchObject([{ from: lost, to: winner.id, epoch: 1, role: 'client',
    superseded: [{ to: loser.id, epoch: 1, role: 'host' }] }])
  expect(a.migrations[0].recoverMs).toBe(0)
  expect(a.migrations[0].convergedMs).toBeGreaterThan(2000)
  expect(b.migrations[0].recoverMs).toBeGreaterThan(b.migrations[0].superseded[0].recoverMs)
})

it('never lets READY or a second purchase overtake a purchase', async () => {
  const rich = JSON.parse(paramsJson)
  rich.economy.startMoney = rich.economy.maxMoney
  const { net, host, clients: [guest] } = await match(['host', 'guest'], new Net(mapJson, true, JSON.stringify(rich)))
  // Whatever arrives late is the purchase, so READY would win any race.
  net.delay = (_from, _to, bytes) => bytes[0] === packet.command && bytes[2] !== 2 ? 200 : 0
  host.game.command(0, 2, 0)
  expect(guest.room.sendCommand(3, 0)).toBe(true)
  expect(guest.room.sendCommand(1, 10)).toBe(true)
  expect(guest.room.sendCommand(2, 0)).toBe(true)
  await net.run(150)
  expect(host.commands).toEqual([])
  await net.run(500)
  expect(host.commands).toEqual([3, 1, 2])
  expect(guest.events).toContain(layout.eventKind.purchase)
  expect(guest.room.metrics().commands).toEqual({ sent: 3, answered: 2, unanswered: 0 })
  // Everyone was ready, so the round began, with the purchase made.
  expect(header(host).phase).toBe(layout.phase.live)
})

it('sends READY anyway when a purchase is lost, and forgets it once the round began', async () => {
  const { net, host, clients: [guest] } = await match(['host', 'guest'], new Net(mapJson, true))
  net.lose = (_from, _to, type, bytes) => type === packet.command && bytes[2] === 3
  guest.room.sendCommand(3, 0)
  guest.room.sendCommand(2, 0)
  await net.run(1900)
  expect(host.commands).toEqual([])
  await net.run(200)
  expect(host.commands).toEqual([2])
  expect(guest.room.metrics().commands).toEqual({ sent: 2, answered: 0, unanswered: 1 })

  guest.room.sendCommand(3, 0)
  guest.room.sendCommand(2, 0)
  host.game.command(0, 2, 0)
  await net.run(3000)
  expect(header(host).phase).toBe(layout.phase.live)
  expect(host.commands).toEqual([2])
})
