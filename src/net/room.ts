import {
  DELIVERY_RELIABLE, DELIVERY_UNRELIABLE_ORDERED, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
} from '@tik-choco/mistlib-web'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { EventInbox, EventQueue } from './eventQueue'
import { RoomMeter } from './metrics'
import type { RoomMetrics } from './metrics'
import { publicMist } from './mistNode'
import type { MistListener, MistTransport } from './mistNode'
import { checkpointTeams, cleanName, encodeControl, packet, PROTO, Protocol } from './protocol'
import type { Beacon, Member, Roster } from './protocol'

const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
const namespace = 'tc-strike:v1:'
const discoveryMs = 2500
const joinMs = 10_000
const snapshotTimeout = 3000
const hostSilence = 250
const migrationWait = 2000
const migrationNotice = 5000
const snapshotTicks = 2
const readyCommand = 2
const maxCommands = 8
/** A purchase or its result may be lost while mistlib replaces a link. The next command then goes out anyway. */
const commandTimeout = 2000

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

export interface TransportInfo {
  engine: 'mistlib' | 'custom'
  /** How peers find each other. Game data always uses the engine's own peer links. */
  signaling: 'public-nostr' | 'loopback-nostr' | 'in-page-nostr' | 'none'
}

/** Skips the 2.5 s discovery window when the caller already knows who hosts. */
export interface OpenOptions {
  as?: 'host' | 'client'
  /** With `as: 'client'`, only join this node. */
  hostId?: string
}

export type RoomStatus = 'connecting' | 'joining' | 'host' | 'client' | 'migrating' | 'offline' | 'error'
export interface RoomInfo {
  code?: string
  status: RoomStatus
  humans: number
  ping?: number
  localSlot: number
  members: readonly Member[]
  message?: string
  migration?: string
  selfId?: string
  hostId?: string
  epoch?: number
  transport?: TransportInfo
}

export const initialRoom: RoomInfo = { status: 'offline', humans: 1, localSlot: 0, members: [] }
const migrationMessage = 'The host disconnected. Restarting the round.'
const creationFailed = 'Could not create the room. Check your connection and try again.'
const connectionFailed = 'Could not connect to the room.'
const restoreFailed = 'The host disconnected and the match could not be restored.'

export interface RoomGame {
  hash: number
  /** A new solo match may have started since the room object was created. */
  currentSeed?(): number
  name(): string
  view(): GameView
  possess(slot: number, team: number, bot: boolean): boolean
  snapshot(slot: number): Uint8Array
  checkpoint(): Uint8Array
  /** This round's public deployments and disarms, including expired charges. */
  operations?(): Uint8Array
  input(slot: number, bytes: Uint8Array): void
  command(slot: number, kind: number, arg: number): void
  applySnapshot(bytes: Uint8Array): boolean
  events(bytes: Uint8Array): void
  becomeClient(slot: number, seed: number): void
  /** False if the match cannot continue here. The room then leaves, so another player can take over. */
  becomeHost(slot: number, seed: number, epoch: number, members: Member[], checkpoint?: Uint8Array): boolean
  fallback(): void
}

export interface Network {
  connect(): Promise<{ node: MistTransport; id: string }>
  subscribe(listener: MistListener): () => void
  now(): number
  wallTime(): number
  transport?: TransportInfo
  linkRtt?(peer: string): number | undefined
}

const mist: Network = {
  connect: () => publicMist.connect(), subscribe: (listener) => publicMist.subscribe(listener), now: () => performance.now(), wallTime: () => Date.now(),
  transport: { engine: 'mistlib', signaling: 'public-nostr' }, linkRtt: (id) => publicMist.linkRtt(id),
}
const dataView = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

export class Room {
  private meter = new RoomMeter(0)
  private protocol = new Protocol()
  private generation = 0
  private switching = Promise.resolve()
  private leaving = Promise.resolve()
  private direct?: OpenOptions
  private readonly unsubscribe: () => void
  private node?: MistTransport
  private id = ''
  private roomId?: string
  private code?: string
  private status: RoomStatus = 'offline'
  private message?: string
  private host?: Candidate
  private candidates = new Map<string, Candidate>()
  private roster?: Roster
  private slots = new Map<string, number>()
  private activity = new Map<string, number>()
  private outEvents = new Map<string, EventQueue>()
  private readonly inbox = new EventInbox((records) => this.game.events(records))
  /** Humans who shared this match and may come back after a broken link. */
  private former = new Set<string>()
  private sent = new Map<number, number>()
  private ping?: number
  private readonly soloSeed: number
  private checkpoint?: Uint8Array
  private discoveryAt = Infinity
  private deadline = Infinity
  private nextJoin = Infinity
  private nextBeacon = Infinity
  private nextAoi = Infinity
  private lastSnapshot = 0
  private migration?: { candidates: Member[]; index: number; at: number }
  private migrationUntil = 0
  private localSlot = 0
  /** Survivors that have not sent an input to this host since it took over. */
  private awaited?: Set<string>
  private commands: [kind: number, arg: number][] = []
  private purchaseAt?: number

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

  /** Without a code this hosts a new room. With a code it joins, or hosts if nobody answers. */
  open(input?: string, options: OpenOptions = {}) {
    const code = input === undefined ? newCode() : roomCode(input)
    if (!code) {
      this.message = 'Enter a valid five-character room code.'
      this.publish()
      return
    }
    const previous = this.leave()
    const attempt = ++this.generation
    const hosting = options.as ? options.as === 'host' : input === undefined
    this.meter = new RoomMeter(this.network.now())
    this.protocol = new Protocol(this.meter.drops)
    this.direct = options.as === 'client' ? options : undefined
    this.code = code
    this.status = hosting ? 'connecting' : 'joining'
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
      this.meter.mark('roomMs', now)
      this.keepAlive(now)
      if (hosting) this.startHosting(now)
      else if (!this.direct) this.discoveryAt = now + discoveryMs
    }).catch(() => {
      if (attempt === this.generation) this.fail(hosting ? creationFailed : connectionFailed)
    })
    return this.switching
  }

  /** Leaves the room and stays offline until `open()`. Resolves once the transport has left. */
  disconnect() {
    ++this.generation
    const left = this.leave()
    this.code = undefined
    this.status = 'offline'
    this.publish()
    return this.switching = this.switching.catch(() => {}).then(() => left)
  }

  metrics(): RoomMetrics {
    let queued = 0
    for (const queue of this.outEvents.values()) queued += queue.length
    const host = this.isClient ? this.host?.id : undefined
    return this.meter.report(this.network.now(), queued, host ? this.network.linkRtt?.(host) : undefined)
  }

  private leave(reset = true) {
    const node = this.node
    const room = this.roomId
    if (this.status === 'client') this.send(this.host?.id, encodeControl(packet.leave, {}))
    else if (this.status === 'host') this.send(undefined, encodeControl(packet.leave, {}))
    if (reset && (this.status === 'client' || this.status === 'migrating' || this.slots.size > 1 ||
        this.former.size > 0 || this.localSlot !== 0)) {
      this.game.fallback()
      this.seed = this.soloSeed
    }
    this.roomId = undefined
    this.host = undefined
    this.roster = undefined
    this.migration = undefined
    this.checkpoint = undefined
    this.inbox.reset()
    this.candidates.clear()
    this.activity.clear()
    this.slots.clear()
    this.outEvents.clear()
    this.sent.clear()
    this.former.clear()
    this.awaited = undefined
    this.clearCommands()
    this.direct = undefined
    this.protocol = new Protocol()
    this.localSlot = 0
    this.ping = undefined
    this.message = undefined
    this.migrationUntil = 0
    this.discoveryAt = this.deadline = this.nextJoin = Infinity
    // Rejoining the same room has to wait for every pending departure.
    if (room && node) {
      const left = node.leaveRoomAsync(room).catch(() => {})
      this.leaving = this.leaving.then(() => left)
    }
    return this.leaving
  }

  dispose() {
    ++this.generation
    this.unsubscribe()
    void this.leave(false)
  }

  private fail(message: string) {
    ++this.generation
    void this.leave()
    this.status = 'error'
    this.message = message
    this.publish()
  }

  private publish() {
    this.change({
      code: this.code, status: this.status, localSlot: this.localSlot, members: this.roster?.players ?? [],
      humans: this.slots.size || 1, ping: this.ping, message: this.message,
      migration: this.isMigrating || this.migrationUntil ? migrationMessage : undefined,
      selfId: this.id || undefined, hostId: this.host?.id, epoch: this.host?.epoch, transport: this.network.transport,
    })
  }

  private send(to: string | undefined, bytes: Uint8Array) {
    if (!this.node || !this.roomId || !bytes.length) return
    const delivery = bytes[0] === packet.input || bytes[0] === packet.snapshot
      ? DELIVERY_UNRELIABLE_ORDERED : DELIVERY_RELIABLE
    this.node.sendMessage(to, bytes, delivery, this.roomId)
    this.meter.count('sent', bytes.length)
  }

  private keepAlive(now: number) {
    if (!this.roomId) return
    this.node?.updatePosition(0, 0, 0, this.roomId)
    this.protocol.trim(now)
    this.nextAoi = now + 5000
  }

  private setRoster(roster: Roster) {
    if (this.isClient && JSON.stringify(roster) === JSON.stringify(this.roster)) return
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
        ...(!bot && (p.slot === this.localSlot || before?.fastEvents) && { fastEvents: true as const }),
      }
    })
    this.setRoster({ epoch: this.host?.epoch ?? 0, hostId: this.id, players })
  }

  private playerName() { return cleanName(this.game.name()) || 'Player' }

  private startHosting(now: number, epoch = 0) {
    this.seed = this.game.currentSeed?.() ?? this.seed
    const view = this.game.view()
    this.host = {
      id: this.id, epoch, hostSince: this.network.wallTime(), tick: view.header.tick,
      humans: 1, max: view.players.length, hash: this.game.hash,
    }
    this.status = 'host'
    this.discoveryAt = this.deadline = this.nextJoin = Infinity
    this.meter.mark('playableMs', now)
    this.hostRoster(view)
    this.beacon(now)
    this.sendRoster()
    this.send(undefined, this.game.checkpoint())
  }

  private beacon(now: number) {
    if (!this.host || this.status !== 'host') return
    const body = {
      epoch: this.host.epoch, hostSince: this.host.hostSince, tick: this.host.tick,
      humans: this.slots.size, max: this.roster?.players.length ?? layout.maxSlots, hash: this.game.hash,
    }
    this.send(undefined, encodeControl(packet.beacon, body))
    // The others wait for this right after a migration, so a lost beacon is repeated sooner then.
    this.nextBeacon = now + (now < this.migrationUntil - migrationNotice + 1000 ? 250 : 1000)
  }

  private sendRoster(to?: string) {
    if (!this.roster) return
    const bytes = encodeControl(packet.roster, this.roster)
    // Sent one by one, because a broadcast easily overtakes a new player's WELCOME and is then ignored.
    if (to) this.send(to, bytes)
    else for (const id of this.slots.keys()) if (id !== this.id) this.send(id, bytes)
  }

  /** Another host won. A mere discovery of the room's first host is not a migration. */
  private giveWay(now: number) {
    if (this.status !== 'host' || (!this.former.size && this.slots.size < 2)) return
    this.awaited = undefined
    this.meter.gaveWay(this.id, now)
  }

  /** A survivor plays under this host, or is known to be gone. */
  private accountFor(id: string, now: number) {
    if (!this.awaited) return
    this.awaited.delete(id)
    if (this.awaited.size) return
    this.awaited = undefined
    this.meter.converged(now)
  }

  private requestJoin(host: Candidate, now: number, deadline: number) {
    this.giveWay(now)
    this.host = host
    this.meter.mark('hostMs', now)
    this.status = 'joining'
    this.discoveryAt = Infinity
    this.deadline = deadline
    this.retryJoin(now)
    this.publish()
  }

  private retryJoin(now: number) {
    this.send(this.host?.id, encodeControl(packet.join, {
      name: this.playerName(), hash: this.game.hash, proto: PROTO, fastEvents: true,
    }))
    this.nextJoin = now + 1000
  }

  private accept(id: string, { name, hash, fastEvents }: { name: string; hash: number; fastEvents?: true }, now: number) {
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
        p.slot === slot ? { ...p, id, name, bot: false, fastEvents } : p) })
    } else {
      // The same node starts over (a reload or a rejoin), so its input numbering restarts too.
      // Passing the slot through a bot clears the sequence that would reject the new inputs.
      const team = Number(Boolean((view.players.find((p) => p.slot === slot)?.flags ?? 0) & layout.playerFlags.def))
      this.game.possess(slot, team, true)
      this.game.possess(slot, team, false)
      this.outEvents.delete(id)
    }
    this.former.delete(id)
    this.activity.set(id, now)
    this.send(id, encodeControl(packet.welcome, { slot, seed: this.seed, tick: view.header.tick }))
    if (existing === undefined) this.sendRoster()
    else this.sendRoster(id)
    this.send(id, this.game.checkpoint())
    this.send(id, this.game.snapshot(slot))
    this.syncOperations(now, id)
    this.flushEvents(now)
  }

  private release(id: string) {
    const slot = this.slots.get(id)
    if (!this.roster || slot === undefined || id === this.id) return
    const player = this.game.view().players.find((p) => p.slot === slot)
    if (!player || !this.game.possess(slot, Number(Boolean(player.flags & layout.playerFlags.def)), true)) return
    this.former.add(id)
    this.activity.delete(id)
    this.outEvents.delete(id)
    this.hostRoster(this.game.view())
    this.sendRoster()
  }

  private startMigration(now: number) {
    if (!this.host || this.status !== 'client') return
    const candidates = migrationCandidates(this.roster?.players ?? [], this.host.id)
    if (!candidates.length) return this.fail(connectionFailed)
    this.migration = { candidates, index: 0, at: now + migrationWait }
    this.meter.hostLost(this.host.id, now)
    this.status = 'migrating'
    this.clearCommands()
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
    if (!candidate) return this.fail(connectionFailed)
    const epoch = this.host.epoch + 1
    if (candidate.id === this.id) {
      const departed = this.host.id
      // The roster and the checkpoint travel separately, so at halftime one of them may still
      // show the old sides. The match resumes from the checkpoint, so its sides count. Who
      // plays each slot comes from the roster, which also knows later joins and departures.
      const teams = this.checkpoint && checkpointTeams(this.checkpoint)
      const members = this.roster.players.map((p) => ({ ...p, team: teams?.get(p.slot) ?? p.team,
        ...(p.id === departed && { id: '', name: 'BOT ' + (p.slot + 1), bot: true, fastEvents: undefined }) }))
      if (!this.game.becomeHost(this.localSlot, this.seed, epoch, members, this.checkpoint)) return this.fail(restoreFailed)
      this.former.add(departed)
      this.setRoster({ epoch, hostId: this.id, players: members })
      for (const member of members) if (!member.bot && member.id !== this.id) this.activity.set(member.id, now)
      this.migration = undefined
      this.migrationUntil = now + migrationNotice
      this.startHosting(now, epoch)
      this.meter.tookOver(this.id, epoch, now)
      this.awaited = new Set(this.activity.keys())
      this.accountFor(this.id, now)
      return
    }
    const beacon = this.candidates.get(candidate.id)
    if (beacon && beacon.epoch === epoch && beacon.hash === this.game.hash) this.followMigration(beacon, now)
  }

  private followMigration(beacon: Candidate, now: number) {
    this.giveWay(now)
    this.clearCommands()
    this.activity.clear()
    this.outEvents.clear()
    this.game.becomeClient(this.localSlot, this.seed)
    this.host = beacon
    this.status = 'client'
    this.lastSnapshot = now
    this.migration = undefined
    this.migrationUntil = now + migrationNotice
    // The previous checkpoint stays until the new host sends its own. It is the same match,
    // and without it another crash right now would reset the score.
    this.inbox.reset()
    this.sent.clear()
    this.ping = undefined
    this.publish()
  }

  private receive(type: number, from: string, payload: unknown, room: string) {
    if (room !== this.roomId || from === this.id) return
    const now = this.network.now()
    if (type === EVENT_PEER_CONNECTED) {
      // Several links often open together, so one announcement serves them all.
      this.nextBeacon = Math.min(this.nextBeacon, now + 100)
      this.nextAoi = now
      if (this.status === 'joining' && from === this.host?.id) this.nextJoin = now
      return
    }
    if (type === EVENT_PEER_DISCONNECTED) {
      this.protocol.forget(from)
      this.candidates.delete(from)
      if (this.status === 'host') {
        this.release(from)
        this.accountFor(from, now)
      } else if (from === this.host?.id) this.startMigration(now)
      return
    }
    if (type !== EVENT_RAW) return
    if (payload instanceof Uint8Array) this.meter.count('received', payload.length)
    const role = this.status === 'host' ? 'host' : this.status === 'client' ? 'client' : 'seeking'
    const message = this.protocol.receive(from, payload, { role, hostId: this.host?.id, slots: this.slots }, now)
    if (!message) return
    switch (message.type) {
      case packet.beacon: {
        const beacon = { ...message.body, id: from }
        const member = this.slots.has(from)
        // A broken link can leave two halves of one match, each with a host. A host without
        // players then gives up its half and rejoins the peer it used to play with.
        if (this.status === 'host' && this.host && this.slots.size === 1 && this.former.has(from) &&
            beacon.hash === this.game.hash && (beacon.humans > 1 || compareHosts(beacon, this.host) < 0)) {
          this.requestJoin(beacon, now, now + joinMs)
          break
        }
        // A single player with a broken link claims the match while everyone else still plays here.
        // If others lost this host too, their inputs stop and the repeated claim succeeds.
        if (this.status === 'host' && this.host && member && beacon.epoch > this.host.epoch && this.activity.size > 1 &&
            [...this.activity].every(([id, at]) => id === from || now - at < hostSilence)) break
        if (!member && (
          this.status === 'client' ||
          (this.status === 'host' && (this.slots.size > 1 || (this.host?.epoch ?? 0) > 0 || beacon.epoch > 0))
        )) break
        if ((!this.host && this.status === 'joining') || member) this.candidates.set(from, beacon)
        // Without a direct link to the host nobody reports its loss, but a successor's beacon does.
        if (this.isClient && member && this.host && beacon.epoch === this.host.epoch + 1 &&
            beacon.hash === this.game.hash && now - this.lastSnapshot >= hostSilence) this.startMigration(now)
        else if (this.isMigrating) this.advanceMigration(now)
        else if (this.status === 'host' && this.host && beacon.hash === this.game.hash && compareHosts(beacon, this.host) < 0) {
          if (this.migrationUntil && beacon.epoch === this.host.epoch && member) this.followMigration(beacon, now)
          else this.requestJoin(beacon, now, now + joinMs)
        } else if (this.status === 'joining' && this.direct) {
          if (!this.host && (!this.direct.hostId || this.direct.hostId === from)) this.requestJoin(beacon, now, this.deadline)
        } else if (this.status === 'joining' && this.host && compareHosts(beacon, this.host) < 0) {
          this.requestJoin(beacon, now, this.deadline)
        }
        break
      }
      case packet.join:
        this.accept(from, message.body, now)
        break
      case packet.welcome:
        if (this.status !== 'joining') break
        this.localSlot = message.body.slot
        this.seed = message.body.seed
        this.game.becomeClient(this.localSlot, this.seed)
        this.status = 'client'
        this.direct = undefined
        this.meter.mark('welcomeMs', now)
        this.meter.restart()
        this.deadline = this.nextJoin = Infinity
        this.lastSnapshot = now
        this.roster = undefined
        this.slots.clear()
        // Another host may count ticks and inputs from lower numbers than the previous one.
        this.checkpoint = undefined
        this.inbox.reset()
        this.sent.clear()
        this.clearCommands()
        this.ping = undefined
        this.activity.clear()
        this.outEvents.clear()
        this.publish()
        break
      case packet.reject:
        if (this.status === 'joining') this.fail(message.body.reason === 'full' ? 'The room is full.' : 'Game versions do not match.')
        break
      case packet.roster:
        if (this.isClient && message.body.epoch === this.host?.epoch) {
          const member = message.body.players.find((p) => p.id === this.id && !p.bot)
          if (member?.slot === this.localSlot) this.setRoster(message.body)
          else if (!member && this.roster && this.host) this.requestJoin(this.host, now, now + joinMs)
        }
        break
      case packet.leave:
        if (this.status === 'host') {
          this.release(from)
          this.accountFor(from, now)
        } else this.startMigration(now)
        break
      case packet.input:
        this.activity.set(from, now)
        this.accountFor(from, now)
        this.game.input(message.slot, message.bytes)
        break
      case packet.command:
        this.game.command(message.slot, message.bytes[2], message.bytes[3])
        break
      case packet.snapshot: {
        const h = layout.header
        if (!this.host || message.bytes[h.epoch] !== (this.host.epoch & 0xff) ||
            message.bytes[h.localSlot] !== this.localSlot || !this.game.applySnapshot(message.bytes)) {
          this.meter.snapshot(undefined, now, snapshotTicks)
          break
        }
        this.lastSnapshot = now
        this.host.tick = dataView(message.bytes).getUint32(h.tick, true)
        this.inbox.snapshot(this.host.tick, message.bytes[h.roundNo], message.bytes[h.phase])
        this.meter.snapshot(this.host.tick, now, snapshotTicks)
        this.meter.followed(this.host.id, this.host.epoch, now)
        // The round has started, so the host would refuse whatever is still waiting.
        if (message.bytes[h.phase] !== layout.phase.buy) this.clearCommands()
        const ack = dataView(message.bytes).getUint32(h.ackSeq, true)
        const at = this.sent.get(ack)
        if (at !== undefined) {
          const rtt = now - at
          this.meter.rtt.add(rtt)
          this.meter.inputs.acked++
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
        if (!this.host || message.bytes[3] !== (this.host.epoch & 0xff)) {
          this.meter.events.stale += message.bytes[2]
          break
        }
        this.meter.events.receivedBatches++
        this.meter.events.received += message.bytes[2]
        this.answerPurchase(message.bytes, now)
        this.inbox.receive(message.bytes.subarray(4))
        break
      case packet.checkpoint:
        if (this.host && message.bytes[3] === (this.host.epoch & 0xff) &&
            dataView(message.bytes).getUint32(12, true) === this.game.hash &&
            (!this.checkpoint || this.checkpoint[3] !== message.bytes[3] || dataView(message.bytes).getUint32(4, true) >= dataView(this.checkpoint).getUint32(4, true))) {
          this.checkpoint = message.bytes.slice()
          this.inbox.checkpoint(dataView(this.checkpoint).getUint32(4, true), this.checkpoint[16])
        }
        break
    }
  }

  update(now: number) {
    if (now >= this.deadline) {
      this.fail(this.status === 'connecting' ? creationFailed : connectionFailed)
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
    if (this.isClient) this.flushCommands(now)
    if (this.status !== 'host') return
    if (now >= this.nextBeacon) {
      this.beacon(now)
      // Repeating the lasting state repairs whatever a player missed while a link was opening.
      this.sendRoster()
      this.send(undefined, this.game.checkpoint())
      this.syncOperations(now)
    }
    for (const [id, at] of this.activity) if (now - at >= 5000) this.release(id)
    this.flushEvents(now)
  }

  sendInput(bytes: Uint8Array, seq: number, now: number) {
    if (!this.isClient || !bytes.length) return
    this.sent.set(seq, now)
    this.meter.inputs.sent++
    if (this.sent.size > 256) {
      const first = this.sent.keys().next()
      if (!first.done) this.sent.delete(first.value)
    }
    this.send(this.host?.id, bytes)
  }

  /**
   * Single messages arrive reliably but in any order (see `mistNode.ts`), and a READY that
   * overtakes a purchase can start the round without it. So each purchase waits for the result
   * of the previous one, and READY waits for all of them.
   */
  sendCommand(kind: number, arg: number) {
    if (!this.isClient || this.commands.length >= maxCommands) return false
    this.commands.push([kind, arg])
    this.flushCommands(this.network.now())
    return true
  }

  private flushCommands(now: number) {
    if (this.purchaseAt !== undefined && now - this.purchaseAt >= commandTimeout) {
      this.purchaseAt = undefined
      this.meter.commands.unanswered++
    }
    while (this.purchaseAt === undefined) {
      const command = this.commands.shift()
      if (!command) return
      this.send(this.host?.id, Uint8Array.of(packet.command, PROTO, ...command))
      this.meter.commands.sent++
      if (command[0] !== readyCommand) this.purchaseAt = now
    }
  }

  /** The host reports every purchase or its denial to the buyer, all items of one command together. */
  private answerPurchase(bytes: Uint8Array, now: number) {
    if (this.purchaseAt === undefined) return
    const { event: e, eventKind: k } = layout
    for (let at = 4; at < bytes.length; at += e.size) {
      const kind = bytes[at + e.kind]
      if ((kind !== k.purchase && kind !== k.buyDenied) || bytes[at + e.slotA] !== this.localSlot) continue
      this.purchaseAt = undefined
      this.meter.commands.answered++
      return this.flushCommands(now)
    }
  }

  private clearCommands() {
    this.commands = []
    this.purchaseAt = undefined
  }

  hostStep(tick: number, events: Uint8Array, buyStart: boolean, now: number) {
    if (this.status !== 'host' || !this.host) return
    this.host.tick = tick
    if (buyStart) {
      this.outEvents.clear()
      this.hostRoster(this.game.view())
      this.sendRoster()
      this.send(undefined, this.game.checkpoint())
    }
    for (const member of this.roster?.players ?? []) {
      if (member.bot || member.id === this.id) continue
      if (tick % snapshotTicks === 0) this.send(member.id, this.game.snapshot(member.slot))
      if (events.length) this.queueEvents(member, events, now, false)
    }
    this.flushEvents(now)
  }

  private syncOperations(now: number, to?: string) {
    if (this.slots.size < 2) return
    const records = this.game.operations?.()
    if (!records?.length) return
    for (const member of this.roster?.players ?? []) {
      if (!member.bot && member.id !== this.id && (!to || member.id === to))
        this.queueEvents(member, records, now, true)
    }
  }

  private queueEvents(member: Member, records: Uint8Array, now: number, history: boolean) {
    const { event: e, eventKind: k } = layout
    const queue = this.outEvents.get(member.id) ?? new EventQueue(Boolean(member.fastEvents))
    for (let at = 0; at + e.size <= records.length; at += e.size) {
      const event = records.subarray(at, at + e.size)
      const kind = event[e.kind], a = event[e.slotA], b = event[e.slotB]
      if (history && !(kind >= k.scan && kind <= k.anchor || kind === k.disarm)) continue
      if (kind === k.reveal) {
        // Only the owner's team sees the sampled contact. The target receives its warning.
        if (member.slot !== b && this.roster?.players.find(p => p.slot === a)?.team !== member.team) continue
      } else if (kind >= 64 && member.slot !== a && member.slot !== b) continue
      queue.push(event, now)
    }
    this.outEvents.set(member.id, queue)
  }

  private flushEvents(now: number) {
    if (!this.host) return
    for (const [id, queue] of this.outEvents) {
      const batch = queue.take(now)
      if (!batch) continue
      const bytes = new Uint8Array(4 + batch.records.length)
      bytes.set([packet.events, PROTO, batch.count, this.host.epoch & 0xff])
      bytes.set(batch.records, 4)
      this.send(id, bytes)
      this.meter.events.sentBatches++
      this.meter.events.sent += batch.count
      this.meter.queueWait.add(batch.waitedMs)
    }
  }
}
