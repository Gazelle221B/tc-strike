import {
  DELIVERY_RELIABLE, DELIVERY_UNRELIABLE_ORDERED, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
} from '@tik-choco/mistlib-web'
import type { MistNode } from '@tik-choco/mistlib-web'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { listenToMist, mistNode } from './mistNode'
import type { MistListener } from './mistNode'
import { cleanName, encodeControl, packet, PROTO, Protocol } from './protocol'
import type { Beacon, Member, Roster } from './protocol'

const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
const namespace = 'tc-strike:v1:'
const discoveryMs = 2500
const joinMs = 10_000
const snapshotTimeout = 3000
const migrationWait = 2000

export function roomCode(input: string) {
  const code = input.trim().toUpperCase()
  return /^[A-HJKMNP-TV-Z2-9]{5}$/.test(code) ? code : undefined
}

function newCode() {
  let code = ''
  const bytes = new Uint8Array(5)
  while (code.length < 5) {
    for (const byte of crypto.getRandomValues(bytes)) {
      if (byte >= Math.floor(256 / alphabet.length) * alphabet.length) continue
      code += alphabet[byte % alphabet.length]
      if (code.length === 5) break
    }
  }
  return code
}

export type Candidate = Beacon & { id: string }

export function compareHosts(a: Candidate, b: Candidate) {
  return b.epoch - a.epoch || a.hostSince - b.hostSince || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function selectHost(candidates: Iterable<Candidate>) {
  return [...candidates].sort(compareHosts)[0]
}

export function migrationCandidates(players: readonly Member[], formerHost: string) {
  return players.filter((p) => !p.bot && p.id !== formerHost).sort((a, b) => a.slot - b.slot)
}

type RoomStatus = 'connecting' | 'joining' | 'host' | 'client' | 'migrating' | 'offline' | 'error'
export interface RoomInfo {
  code?: string
  status: RoomStatus
  humans: number
  ping?: number
  localSlot: number
  members: readonly Member[]
  message?: string
  migration?: string
}

export const initialRoom: RoomInfo = { status: 'connecting', humans: 1, localSlot: 0, members: [] }
const migrationMessage = 'ホストが切断しました。ラウンドをやり直します'

interface RoomGame {
  hash: number
  name(): string
  view(): GameView
  possess(slot: number, team: number, bot: boolean): boolean
  snapshot(slot: number): Uint8Array
  checkpoint(): Uint8Array
  input(slot: number, bytes: Uint8Array): void
  command(slot: number, kind: number, arg: number): void
  applySnapshot(bytes: Uint8Array): boolean
  events(bytes: Uint8Array): void
  becomeClient(slot: number, seed: number): void
  becomeHost(slot: number, seed: number, epoch: number, members: Member[], checkpoint?: Uint8Array): void
  fallback(): void
}

type Transport = Pick<MistNode, 'joinRoomAsync' | 'leaveRoomAsync' | 'updatePosition' | 'sendMessage'>
interface Network {
  connect(): Promise<{ node: Transport; id: string }>
  subscribe(listener: MistListener): () => void
  now(): number
  wallTime(): number
}

const mist: Network = { connect: mistNode, subscribe: listenToMist, now: () => performance.now(), wallTime: () => Date.now() }
const dataView = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

export class Room {
  private protocol = new Protocol()
  private generation = 0
  private switching = Promise.resolve()
  private readonly unsubscribe: () => void
  private node?: Transport
  private id = ''
  private roomId?: string
  private code?: string
  private status: RoomStatus = 'connecting'
  private message?: string
  private host?: Candidate
  private candidates = new Map<string, Candidate>()
  private roster?: Roster
  private slots = new Map<string, number>()
  private activity = new Map<string, number>()
  private outEvents = new Map<string, Uint8Array[]>()
  private sent = new Map<number, number>()
  private ping?: number
  private readonly soloSeed: number
  private checkpoint?: Uint8Array
  private discoveryAt = Infinity
  private deadline = Infinity
  private nextJoin = Infinity
  private nextBeacon = Infinity
  private nextAoi = Infinity
  private nextEvents = 0
  private lastSnapshot = 0
  private migration?: { candidates: Member[]; index: number; at: number }
  private migrationUntil = 0
  private localSlot = 0

  constructor(private readonly game: RoomGame, private seed: number, private readonly change: (info: RoomInfo) => void,
    private readonly network: Network = mist, private readonly fatal: (error: unknown) => void = (error) => { throw error }) {
    this.soloSeed = seed
    this.unsubscribe = network.subscribe((type, from, payload, room) => {
      try { this.receive(type, from, payload, room) } catch (error) { this.fatal(error) }
    })
  }

  get active() { return this.status === 'client' || (this.status === 'host' && this.slots.size > 1) }
  get isClient() { return this.status === 'client' }
  get isMigrating() { return this.status === 'migrating' }

  open(input?: string) {
    const code = input === undefined ? newCode() : roomCode(input)
    if (!code) {
      this.message = '部屋コードは英数字5文字で入力してください'
      this.publish()
      return
    }
    const previous = this.leave()
    const attempt = ++this.generation
    this.code = code
    this.status = input === undefined ? 'connecting' : 'joining'
    this.deadline = this.network.now() + joinMs
    this.publish()
    const room = namespace + code
    this.switching = this.switching.catch(() => {}).then(async () => {
      await previous
      if (attempt !== this.generation) return
      const { node, id } = await this.network.connect()
      if (attempt !== this.generation) return
      this.node = node
      this.id = id
      await node.joinRoomAsync(room)
      if (attempt !== this.generation) {
        await node.leaveRoomAsync(room)
        return
      }
      this.roomId = room
      const now = this.network.now()
      this.keepAlive(now)
      if (input === undefined) this.startHosting(now)
      else this.discoveryAt = now + discoveryMs
    }).catch(() => {
      if (attempt === this.generation) this.fail(input === undefined ? undefined : '接続できませんでした')
    })
    return this.switching
  }

  private leave(reset = true) {
    const node = this.node
    const room = this.roomId
    if (this.status === 'client') this.send(this.host?.id, encodeControl(packet.leave, {}))
    else if (this.status === 'host') this.send(undefined, encodeControl(packet.leave, {}))
    if (reset && (this.status === 'client' || this.status === 'migrating' || this.slots.size > 1 || this.localSlot !== 0)) {
      this.game.fallback()
      this.seed = this.soloSeed
    }
    this.roomId = undefined
    this.host = undefined
    this.roster = undefined
    this.migration = undefined
    this.checkpoint = undefined
    this.candidates.clear()
    this.activity.clear()
    this.slots.clear()
    this.outEvents.clear()
    this.sent.clear()
    this.protocol = new Protocol()
    this.localSlot = 0
    this.ping = undefined
    this.message = undefined
    this.migrationUntil = 0
    this.discoveryAt = this.deadline = this.nextJoin = Infinity
    return room && node ? node.leaveRoomAsync(room).catch(() => {}) : Promise.resolve()
  }

  dispose() {
    ++this.generation
    this.unsubscribe()
    void this.leave(false)
  }

  private fail(message?: string) {
    ++this.generation
    void this.leave()
    this.status = message ? 'error' : 'offline'
    this.message = message
    this.publish()
  }

  private publish() {
    this.change({
      code: this.code, status: this.status, localSlot: this.localSlot, members: this.roster?.players ?? [],
      humans: this.slots.size || 1, ping: this.ping, message: this.message,
      migration: this.isMigrating || this.migrationUntil ? migrationMessage : undefined,
    })
  }

  private send(to: string | undefined, bytes: Uint8Array) {
    if (!this.node || !this.roomId || !bytes.length) return
    const delivery = bytes[0] === packet.input || bytes[0] === packet.snapshot
      ? DELIVERY_UNRELIABLE_ORDERED : DELIVERY_RELIABLE
    this.node.sendMessage(to, bytes, delivery, this.roomId)
  }

  private keepAlive(now: number) {
    if (!this.roomId) return
    this.node?.updatePosition(0, 0, 0, this.roomId)
    this.protocol.trim(now)
    this.nextAoi = now + 5000
  }

  private setRoster(roster: Roster) {
    this.roster = roster
    this.slots = new Map(roster.players.filter((p) => !p.bot).map((p) => [p.id, p.slot]))
    this.publish()
  }

  private hostRoster(view: GameView) {
    const previous = this.roster?.players ?? []
    const players: Member[] = view.players.map((p) => {
      const bot = Boolean(p.flags & layout.playerFlags.bot)
      const before = previous.find((entry) => entry.slot === p.slot)
      return {
        slot: p.slot, team: p.flags & layout.playerFlags.def ? 1 : 0, bot,
        id: bot ? '' : p.slot === this.localSlot ? this.id : before?.id ?? '',
        name: bot ? 'BOT ' + (p.slot + 1) : p.slot === this.localSlot ? this.playerName() : before?.name ?? 'Player',
      }
    })
    this.setRoster({ epoch: this.host?.epoch ?? 0, hostId: this.id, players })
  }

  private playerName() { return cleanName(this.game.name()) || 'Player' }

  private startHosting(now: number, epoch = 0) {
    const view = this.game.view()
    this.host = {
      id: this.id, epoch, hostSince: this.network.wallTime(), tick: view.header.tick,
      humans: 1, max: view.players.length, hash: this.game.hash,
    }
    this.status = 'host'
    this.discoveryAt = this.deadline = this.nextJoin = Infinity
    this.nextEvents = now
    this.hostRoster(view)
    this.beacon(now)
    this.sendRoster()
    this.send(undefined, this.game.checkpoint())
  }

  private beacon(now: number, to?: string) {
    if (!this.host || this.status !== 'host') return
    const body = {
      epoch: this.host.epoch, hostSince: this.host.hostSince, tick: this.host.tick,
      humans: this.slots.size, max: this.roster?.players.length ?? layout.maxSlots, hash: this.game.hash,
    }
    this.send(to, encodeControl(packet.beacon, body))
    if (!to) this.nextBeacon = now + 1000
  }

  private sendRoster(to?: string) {
    if (this.roster) this.send(to, encodeControl(packet.roster, this.roster))
  }

  private requestJoin(host: Candidate, now: number, deadline: number) {
    this.host = host
    this.status = 'joining'
    this.discoveryAt = Infinity
    this.deadline = deadline
    this.retryJoin(now)
    this.publish()
  }

  private retryJoin(now: number) {
    this.send(this.host?.id, encodeControl(packet.join, { name: this.playerName(), hash: this.game.hash, proto: PROTO }))
    this.nextJoin = now + 1000
  }

  private accept(id: string, name: string, hash: number, now: number) {
    if (!this.roster) return
    const reject = (reason: 'full' | 'version') => this.send(id, encodeControl(packet.reject, { reason }))
    if (hash !== this.game.hash) return reject('version')
    const existing = this.slots.get(id)
    let slot = existing
    const view = this.game.view()
    if (slot === undefined) {
      // Team assignments can change at halftime.
      this.hostRoster(view)
      const humans = [0, 0]
      for (const p of this.roster.players) if (!p.bot) humans[p.team]++
      const bots = this.roster.players.filter((p) => p.bot).map((p) => ({
        ...p, alive: (view.players.find((row) => row.slot === p.slot)?.hp ?? 0) > 0,
      }))
      bots.sort((a, b) => Number(b.alive) - Number(a.alive) || humans[a.team] - humans[b.team] || a.slot - b.slot)
      const bot = bots[0]
      if (!bot || !this.game.possess(bot.slot, bot.team, false)) return reject('full')
      slot = bot.slot
      this.setRoster({ ...this.roster, players: this.roster.players.map((p) =>
        p.slot === slot ? { ...p, id, name, bot: false } : p) })
    }
    this.activity.set(id, now)
    this.send(id, encodeControl(packet.welcome, { slot, seed: this.seed, tick: view.header.tick }))
    this.sendRoster(existing === undefined ? undefined : id)
    this.send(id, this.game.checkpoint())
    this.send(id, this.game.snapshot(slot))
  }

  private release(id: string) {
    const slot = this.slots.get(id)
    if (!this.roster || slot === undefined || id === this.id) return
    const player = this.game.view().players.find((p) => p.slot === slot)
    if (!player || !this.game.possess(slot, Number(Boolean(player.flags & layout.playerFlags.def)), true)) return
    this.activity.delete(id)
    this.outEvents.delete(id)
    this.hostRoster(this.game.view())
    this.sendRoster()
  }

  private startMigration(now: number) {
    if (!this.host || this.status !== 'client') return
    const candidates = migrationCandidates(this.roster?.players ?? [], this.host.id)
    if (!candidates.length) return this.fail('接続できませんでした')
    this.migration = { candidates, index: 0, at: now + migrationWait }
    this.status = 'migrating'
    this.ping = undefined
    this.sent.clear()
    this.publish()
    this.advanceMigration(now)
  }

  private advanceMigration(now: number) {
    const migration = this.migration
    if (!migration || !this.host || !this.roster) return
    if (now >= migration.at) {
      migration.index++
      migration.at = now + migrationWait
    }
    const candidate = migration.candidates[migration.index]
    if (!candidate) return this.fail('接続できませんでした')
    const epoch = this.host.epoch + 1
    if (candidate.id === this.id) {
      const departed = this.host.id
      const members = this.roster.players.map((p) => p.id === departed
        ? { ...p, id: '', name: 'BOT ' + (p.slot + 1), bot: true } : p)
      this.game.becomeHost(this.localSlot, this.seed, epoch, members, this.checkpoint)
      this.setRoster({ epoch, hostId: this.id, players: members })
      for (const member of members) if (!member.bot && member.id !== this.id) this.activity.set(member.id, now)
      this.migration = undefined
      this.migrationUntil = now + 5000
      this.startHosting(now, epoch)
      return
    }
    const beacon = this.candidates.get(candidate.id)
    if (beacon && beacon.epoch === epoch && beacon.hash === this.game.hash) this.followMigration(beacon, now)
  }

  private followMigration(beacon: Candidate, now: number) {
    this.activity.clear()
    this.outEvents.clear()
    this.game.becomeClient(this.localSlot, this.seed)
    this.host = beacon
    this.status = 'client'
    this.lastSnapshot = now
    this.migration = undefined
    this.migrationUntil = now + 5000
    this.checkpoint = undefined
    this.sent.clear()
    this.ping = undefined
    this.publish()
  }

  private receive(type: number, from: string, payload: unknown, room: string) {
    if (room !== this.roomId || from === this.id) return
    const now = this.network.now()
    if (type === EVENT_PEER_CONNECTED) {
      if (this.status === 'host') this.beacon(now, from)
      return
    }
    if (type === EVENT_PEER_DISCONNECTED) {
      this.protocol.forget(from)
      this.candidates.delete(from)
      if (this.status === 'host') this.release(from)
      else if (from === this.host?.id) this.startMigration(now)
      return
    }
    if (type !== EVENT_RAW) return
    const role = this.status === 'host' ? 'host' : this.status === 'client' ? 'client' : 'seeking'
    const message = this.protocol.receive(from, payload, { role, hostId: this.host?.id, slots: this.slots }, now)
    if (!message) return
    switch (message.type) {
      case packet.beacon: {
        const beacon = { ...message.body, id: from }
        const member = this.slots.has(from)
        if (!member && ((this.status === 'host' && this.host && this.host.epoch > 0) ||
            ((this.status === 'host' || this.status === 'client') && beacon.epoch > 0))) break
        if ((!this.host && this.status === 'joining') || member) this.candidates.set(from, beacon)
        if (this.isMigrating) this.advanceMigration(now)
        else if (this.status === 'host' && this.host && beacon.hash === this.game.hash && compareHosts(beacon, this.host) < 0) {
          if (this.migrationUntil && beacon.epoch === this.host.epoch && member) this.followMigration(beacon, now)
          else this.requestJoin(beacon, now, now + joinMs)
        } else if (this.status === 'client' && this.host?.epoch === 0 && beacon.epoch === 0 &&
            beacon.hash === this.game.hash && compareHosts(beacon, this.host) < 0) {
          this.requestJoin(beacon, now, now + joinMs)
        } else if (this.status === 'joining' && this.host && compareHosts(beacon, this.host) < 0) {
          this.requestJoin(beacon, now, this.deadline)
        }
        break
      }
      case packet.join:
        this.accept(from, message.body.name, message.body.hash, now)
        break
      case packet.welcome:
        if (this.status !== 'joining') break
        this.localSlot = message.body.slot
        this.seed = message.body.seed
        this.game.becomeClient(this.localSlot, this.seed)
        this.status = 'client'
        this.deadline = this.nextJoin = Infinity
        this.lastSnapshot = now
        this.roster = undefined
        this.slots.clear()
        this.activity.clear()
        this.outEvents.clear()
        this.publish()
        break
      case packet.reject:
        if (this.status === 'joining') this.fail(message.body.reason === 'full' ? '部屋が満員です' : 'ゲームのバージョンが異なります')
        break
      case packet.roster:
        if (this.isClient && message.body.epoch === this.host?.epoch) {
          const member = message.body.players.find((p) => p.id === this.id && !p.bot)
          if (member?.slot === this.localSlot) this.setRoster(message.body)
          else if (!member && this.roster && this.host) this.requestJoin(this.host, now, now + joinMs)
        }
        break
      case packet.leave:
        if (this.status === 'host') this.release(from)
        else this.startMigration(now)
        break
      case packet.input:
        this.activity.set(from, now)
        this.game.input(message.slot, message.bytes)
        break
      case packet.command:
        this.game.command(message.slot, message.bytes[2], message.bytes[3])
        break
      case packet.snapshot: {
        const h = layout.header
        if (!this.host || message.bytes[h.epoch] !== (this.host.epoch & 0xff) ||
            message.bytes[h.localSlot] !== this.localSlot || !this.game.applySnapshot(message.bytes)) break
        this.lastSnapshot = now
        if (this.host) this.host.tick = dataView(message.bytes).getUint32(h.tick, true)
        const ack = dataView(message.bytes).getUint32(h.ackSeq, true)
        const at = this.sent.get(ack)
        if (at !== undefined) {
          const rtt = now - at
          const ping = Math.round(this.ping === undefined ? rtt : this.ping * 0.8 + rtt * 0.2)
          if (ping !== this.ping) {
            this.ping = ping
            this.publish()
          }
          for (const seq of this.sent.keys()) {
            if (((ack - seq) >>> 0) < 0x80000000) this.sent.delete(seq)
          }
        }
        break
      }
      case packet.events:
        if (this.host && message.bytes[3] === (this.host.epoch & 0xff)) this.game.events(message.bytes.subarray(4))
        break
      case packet.checkpoint:
        if (this.host && message.bytes[3] === (this.host.epoch & 0xff) &&
            dataView(message.bytes).getUint32(12, true) === this.game.hash &&
            (!this.checkpoint || dataView(message.bytes).getUint32(4, true) >= dataView(this.checkpoint).getUint32(4, true))) {
          this.checkpoint = message.bytes.slice()
        }
        break
    }
  }

  update(now: number) {
    if (now >= this.deadline) {
      this.fail(this.status === 'connecting' ? undefined : '接続できませんでした')
      return
    }
    if (!this.roomId) return
    if (now >= this.nextAoi) this.keepAlive(now)
    if (this.migrationUntil && now >= this.migrationUntil) {
      this.migrationUntil = 0
      this.publish()
    }
    if (this.isMigrating) return this.advanceMigration(now)
    if (this.isClient && now - this.lastSnapshot >= snapshotTimeout) return this.startMigration(now)
    if (now >= this.discoveryAt) {
      const host = selectHost(this.candidates.values())
      if (host) this.requestJoin(host, now, this.deadline)
      else this.startHosting(now)
    }
    if (now >= this.nextJoin) this.retryJoin(now)
    if (this.status !== 'host') return
    if (now >= this.nextBeacon) {
      this.beacon(now)
      if (this.migrationUntil) {
        this.sendRoster()
        this.send(undefined, this.game.checkpoint())
      }
    }
    for (const [id, at] of this.activity) if (now - at >= 5000) this.release(id)
    if (now >= this.nextEvents) this.flushEvents(now)
  }

  sendInput(bytes: Uint8Array, seq: number, now: number) {
    if (!this.isClient || !bytes.length) return
    this.sent.set(seq, now)
    if (this.sent.size > 256) {
      const first = this.sent.keys().next()
      if (!first.done) this.sent.delete(first.value)
    }
    this.send(this.host?.id, bytes)
  }

  sendCommand(kind: number, arg: number) {
    if (!this.isClient) return false
    this.send(this.host?.id, Uint8Array.of(packet.command, PROTO, kind, arg))
    return true
  }

  hostStep(tick: number, events: Uint8Array, buyStart: boolean, now: number) {
    if (this.status !== 'host' || !this.host) return
    this.host.tick = tick
    if (buyStart) {
      this.hostRoster(this.game.view())
      this.sendRoster()
      this.send(undefined, this.game.checkpoint())
    }
    const e = layout.event
    for (const [id, slot] of this.slots) {
      if (id === this.id) continue
      if (tick % 2 === 0) this.send(id, this.game.snapshot(slot))
      if (!events.length) continue
      const queue = this.outEvents.get(id) ?? []
      for (let at = 0; at < events.length; at += e.size) {
        const event = events.subarray(at, at + e.size)
        if (event[e.kind] < 64 || event[e.slotA] === slot || event[e.slotB] === slot) queue.push(event)
      }
      this.outEvents.set(id, queue)
    }
    if (now >= this.nextEvents) this.flushEvents(now)
  }

  private flushEvents(now: number) {
    if (!this.host) return
    const e = layout.event
    let sent = false
    for (const [id, queue] of this.outEvents) {
      const count = Math.min(32, queue.length)
      if (!count) continue
      const bytes = new Uint8Array(4 + count * e.size)
      bytes.set([packet.events, PROTO, count, this.host.epoch & 0xff])
      queue.splice(0, count).forEach((event, index) => bytes.set(event, 4 + index * e.size))
      this.send(id, bytes)
      sent = true
    }
    if (sent) this.nextEvents = now + 200
  }
}
