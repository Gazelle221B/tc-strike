import { layout, validSnapshotFlags } from '../game/layout'

export const PROTO = layout.proto
export const packet = {
  ...layout.types, beacon: 0x10, join: 0x11, welcome: 0x12, reject: 0x13, roster: 0x14, leave: 0x16,
} as const

export interface Beacon { epoch: number; hostSince: number; tick: number; humans: number; max: number; hash: number }
export interface Member {
  slot: number; id: string; name: string; team: 0 | 1; bot: boolean
  /** Accepts up to 40 EVENTS per second. Older builds ignore the field and stay at 5. */
  fastEvents?: true
}
export interface Roster { epoch: number; hostId: string; players: Member[] }
export interface Welcome { slot: number; seed: number; tick: number }
export type Rejection = 'full' | 'version'

type BinaryKind = typeof packet.input | typeof packet.snapshot | typeof packet.events | typeof packet.command | typeof packet.checkpoint
type JsonBody = {
  [packet.beacon]: Beacon
  [packet.join]: { name: string; hash: number; proto: typeof PROTO; fastEvents?: true }
  [packet.welcome]: Welcome
  [packet.reject]: { reason: Rejection }
  [packet.roster]: Roster
  [packet.leave]: Record<string, never>
}
type JsonKind = keyof JsonBody
type Control = { [K in JsonKind]: { type: K; body: JsonBody[K] } }[JsonKind]
export type Message =
  | Control
  | { type: typeof packet.input | typeof packet.command; bytes: Uint8Array; slot: number }
  | { type: typeof packet.snapshot | typeof packet.events | typeof packet.checkpoint; bytes: Uint8Array }

export interface Authority {
  role: 'seeking' | 'host' | 'client'
  hostId?: string
  slots: ReadonlyMap<string, number>
}

const maxSlots = layout.maxSlots
const u32 = 0xffffffff
const bounds = new Map<number, [number, number]>([
  [packet.input, [4 + layout.input.size, 4 + 3 * layout.input.size]],
  [packet.snapshot, [layout.header.size + layout.local.size, layout.maxSnapshotLen]],
  [packet.events, [4 + layout.event.size, 4 + 32 * layout.event.size]],
  [packet.command, [4, 4]], [packet.checkpoint, [28, 512]],
  [packet.beacon, [4, 256]], [packet.join, [4, 256]], [packet.welcome, [4, 256]],
  [packet.reject, [4, 256]], [packet.roster, [4, 2048]], [packet.leave, [4, 16]],
])
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const eventKinds = new Set<number>(Object.values(layout.eventKind))
const kinds = layout.eventKind
const buttonMask = Object.values(layout.buttons).reduce<number>((mask, bit) => mask | bit, 0)
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const nodeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value)
const slot = (value: unknown): value is number => integer(value, 0, maxSlots - 1)
const optionalSlot = (value: number) => value === layout.none || slot(value)
const team = (value: unknown): value is 0 | 1 => value === 0 || value === 1
const purchase = (arg: number) => arg === 10 || (arg >= 2 && arg <= 4)

export function cleanName(value: string) {
  return [...value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 16).join('')
}

export function encodeControl<K extends JsonKind>(type: K, body: JsonBody[K]) {
  const json = encoder.encode(JSON.stringify(body))
  const bytes = new Uint8Array(json.length + 2)
  bytes.set([type, PROTO])
  bytes.set(json, 2)
  return bytes
}

function readControl(type: number, bytes: Uint8Array): Control | undefined {
  let body: unknown
  try {
    body = JSON.parse(decoder.decode(bytes.subarray(2)))
  } catch {
    return
  }
  if (!object(body)) return
  switch (type) {
    case packet.beacon: {
      const { epoch, hostSince, tick, humans, max, hash } = body
      if (integer(epoch, 0, u32) && integer(hostSince, 0, Number.MAX_SAFE_INTEGER) &&
          integer(tick, 0, u32) && integer(max, 1, maxSlots) && integer(humans, 1, max) && integer(hash, 0, u32)) {
        return { type, body: { epoch, hostSince, tick, humans, max, hash } }
      }
      break
    }
    case packet.join: {
      const name = typeof body.name === 'string' ? cleanName(body.name) : ''
      if (name && integer(body.hash, 0, u32) && body.proto === PROTO)
        return { type, body: { name, hash: body.hash, proto: PROTO, ...(body.fastEvents === true && { fastEvents: true }) } }
      break
    }
    case packet.welcome:
      if (slot(body.slot) && integer(body.seed, 0, u32) && integer(body.tick, 0, u32))
        return { type, body: { slot: body.slot, seed: body.seed, tick: body.tick } }
      break
    case packet.reject:
      if (body.reason === 'full' || body.reason === 'version') return { type, body: { reason: body.reason } }
      break
    case packet.roster: {
      if (!integer(body.epoch, 0, u32) || !nodeId(body.hostId) || !Array.isArray(body.players) ||
          body.players.length === 0 || body.players.length > maxSlots) return
      const players: Member[] = []
      const seenSlots = new Set<number>()
      const seenIds = new Set<string>()
      for (const p of body.players as unknown[]) {
        if (!object(p) || !slot(p.slot) || seenSlots.has(p.slot) || !team(p.team) || typeof p.bot !== 'boolean' ||
            typeof p.name !== 'string') return
        const id = p.id
        if (p.bot ? id !== '' : !nodeId(id) || seenIds.has(id)) return
        const name = cleanName(p.name)
        if (!name) return
        seenSlots.add(p.slot)
        if (typeof id === 'string' && id) seenIds.add(id)
        players.push({ slot: p.slot, name, team: p.team, bot: p.bot, id: typeof id === 'string' ? id : '',
          ...(!p.bot && p.fastEvents === true && { fastEvents: true }) })
      }
      if (seenIds.has(body.hostId)) return { type, body: { epoch: body.epoch, hostId: body.hostId, players } }
      break
    }
    case packet.leave:
      if (!Object.keys(body).length) return { type, body: {} }
      break
  }
}

function validBinary(type: BinaryKind, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const { input: i, header: h, player: p, local: l, event: e } = layout
  const count = bytes[2]
  switch (type) {
    case packet.input: {
      if (count < 1 || count > 3 || bytes[3] !== 0 || bytes.length !== 4 + count * i.size) return false
      let previous: number | undefined
      for (let off = 4; off < bytes.length; off += i.size) {
        const seq = view.getUint32(off + i.seq, true)
        const delta = previous === undefined ? 1 : (seq - previous) >>> 0
        if (!delta || delta > 0x7fffffff || bytes[off + i.reserved] !== 0 ||
            bytes[off + i.weaponSel] > 3 || view.getInt16(off + i.pitch, true) === -32768 ||
            view.getUint16(off + i.buttons, true) & ~buttonMask) return false
        previous = seq
      }
      return true
    }
    case packet.command:
      return count === 1 ? purchase(bytes[3]) : (count === 2 || count === 3) && bytes[3] === 0
    case packet.snapshot: {
      const players = bytes[h.count]
      const local = h.size + p.size * players
      if (!players || players > maxSlots || !validSnapshotFlags(bytes[h.flags], bytes[h.phase], false) ||
          bytes.length !== local + l.size ||
          !slot(bytes[h.localSlot]) || !optionalSlot(bytes[h.bombSlot]) || bytes[h.phase] > 4 ||
          !bytes[h.roundNo] || bytes[h.bombState] > 4 || bytes[h.winner] > 2 || bytes[h.reason] > 4) return false
      let seen = 0
      for (let off = h.size; off < local; off += p.size) {
        const id = bytes[off + p.slot]
        if (!slot(id) || seen & (1 << id) || bytes[off + p.reserved] || bytes[off + p.weaponId] > 4 ||
            view.getInt16(off + p.pitch, true) === -32768 || bytes[off + p.hp] > 100 ||
            Boolean(bytes[off + p.flags] & layout.playerFlags.alive) !== (bytes[off + p.hp] > 0)) return false
        seen |= 1 << id
      }
      if (!(seen & (1 << bytes[h.localSlot]))) return false
      for (let off = 0; off <= l.spray; off += 4) {
        if (!Number.isFinite(view.getFloat32(local + off, true))) return false
      }
      return view.getFloat32(local + l.spray, true) >= 0 && bytes[local + l.armor] <= 100 &&
        !(view.getUint16(local + l.prevButtons, true) & ~buttonMask)
    }
    case packet.events:
      if (count < 1 || count > 32 || bytes.length !== 4 + count * e.size) return false
      for (let off = 4; off < bytes.length; off += e.size) {
        const kind = bytes[off + e.kind]
        const arg = bytes[off + e.arg]
        const a = bytes[off + e.slotA], b = bytes[off + e.slotB]
        if (!eventKinds.has(kind) || !optionalSlot(a) || !optionalSlot(b)) return false
        if (kind >= kinds.scan && kind <= kinds.disarm) {
          // A withdrawn anchor has no destroyer. Deployments have no target.
          if (!slot(a) || arg !== 0 || (kind <= kinds.anchor && b !== layout.none) ||
              (kind === kinds.reveal && !slot(b)) || a === b) return false
        }
        if ((kind === kinds.shot || kind === kinds.dryFire || kind === kinds.reloadStart || kind === kinds.phaseChange) && arg > 4 ||
            kind === kinds.kill && (arg & 0x7f) > 4 ||
            kind === kinds.roundEnd && (arg < 1 || arg > 4) ||
            kind === kinds.purchase && !purchase(arg) ||
            kind === kinds.buyDenied && (arg < 1 || arg > 5)) return false
      }
      return true
    case packet.checkpoint: {
      const checksumAt = bytes.length - 4
      if (count > maxSlots || bytes.length !== 28 + 18 * count) return false
      let checksum = 0x811c9dc5
      for (let off = 0; off < checksumAt; off++) checksum = Math.imul(checksum ^ bytes[off], 0x01000193)
      return (checksum >>> 0) === view.getUint32(checksumAt, true)
    }
  }
}

/** The team of each slot when a checkpoint was taken. */
export function checkpointTeams(bytes: Uint8Array) {
  const teams = new Map<number, 0 | 1>()
  for (let i = 0; i < bytes[2]; i++) {
    const side = bytes[25 + 18 * i]
    if (team(side)) teams.set(bytes[24 + 18 * i], side)
  }
  return teams
}

interface Bucket { tokens: number; at: number }

export class Protocol {
  private readonly peers = new Map<string, Map<number, Bucket>>()

  constructor(private readonly drops = { rateLimited: 0, invalid: 0 }) {}

  private allow(from: string, type: number, now: number) {
    let buckets = this.peers.get(from)
    if (!buckets) {
      // Bound storage for transient discovery peers in a public room.
      if (this.peers.size === 128) return false
      buckets = new Map()
      this.peers.set(from, buckets)
    }
    // Snapshots arrive at 32 Hz and shot events as they happen, so both need their own budget.
    const rate = type === packet.input ? 100 : type === packet.command ? 10 :
      type === packet.join ? 2 : type === packet.snapshot || type === packet.events ? 40 :
      type === packet.roster ? 10 : 5
    const previous = buckets.get(type)
    const tokens = previous ? Math.min(rate, previous.tokens + Math.max(0, now - previous.at) * rate / 1000) : rate
    buckets.set(type, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now })
    if (tokens < 1) this.drops.rateLimited++
    return tokens >= 1
  }

  forget(id: string) { this.peers.delete(id) }

  trim(now: number) {
    for (const [id, buckets] of this.peers) {
      if ([...buckets.values()].every((bucket) => now - bucket.at > 10_000)) this.peers.delete(id)
    }
  }

  receive(from: string, payload: unknown, authority: Authority, now: number): Message | undefined {
    const limited = this.drops.rateLimited
    const message = this.read(from, payload, authority, now)
    if (!message && this.drops.rateLimited === limited) this.drops.invalid++
    return message
  }

  private read(from: string, payload: unknown, authority: Authority, now: number): Message | undefined {
    if (!nodeId(from) || !(payload instanceof Uint8Array) || payload[1] !== PROTO) return
    const type = payload[0]
    const range = bounds.get(type)
    if (!range || payload.length < range[0] || payload.length > range[1]) return
    const sourceSlot = authority.slots.get(from)
    if (type === packet.input || type === packet.command) {
      if (authority.role !== 'host' || !slot(sourceSlot)) return
      if (this.allow(from, type, now) && validBinary(type, payload)) return { type, bytes: payload, slot: sourceSlot }
      return
    }
    if (type === packet.snapshot || type === packet.events || type === packet.checkpoint) {
      if (authority.role !== 'client' || from !== authority.hostId) return
      if (this.allow(from, type, now) && validBinary(type, payload)) return { type, bytes: payload }
      return
    }
    if (type === packet.welcome || type === packet.roster || type === packet.reject) {
      if (authority.role === 'host' || from !== authority.hostId) return
    } else if (type === packet.join) {
      if (authority.role !== 'host') return
    } else if (type === packet.leave) {
      if (authority.role === 'host' ? !slot(sourceSlot) : from !== authority.hostId) return
    }
    if (!this.allow(from, type, now)) return
    const control = readControl(type, payload)
    if (control?.type === packet.roster && control.body.hostId !== from) return
    return control
  }
}
