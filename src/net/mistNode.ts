import { mistSignalingConfig } from './mistSignaling'
import { DELIVERY_RELIABLE, DELIVERY_RELIABLE_UNORDERED, MistNode } from '@tik-choco/mistlib-web'

export type MistTransport = Pick<MistNode, 'joinRoomAsync' | 'leaveRoomAsync' | 'updatePosition' | 'sendMessage'>
export type MistListener = (type: number, fromId: string, payload: unknown, roomId: string) => void

export const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')

/**
 * mistlib picks direct neighbors by position. When every node reports the same point, a late
 * joiner stops at its first link or two and reaches the others through them, so losing the host
 * also cuts the remaining players off from each other. Each node therefore reports a fixed seat
 * derived from its ID, well inside the area of interest. It says nothing about the game.
 */
export function seat(id: string): [number, number, number] {
  let hash = 0x811c9dc5
  const next = () => {
    for (const byte of new TextEncoder().encode(id)) hash = Math.imul(hash ^ byte, 0x01000193)
    return ((hash >>> 8) % 6400) / 100 - 32
  }
  return [next(), next(), next()]
}

/** mistlib allows one node per page. This owns that node and replaces it when it goes stale. */
export class MistEngine {
  private readonly listeners = new Set<MistListener>()
  private started?: Promise<{ node: MistTransport; id: string }>
  private node?: MistNode
  private stale = false

  constructor(private readonly config: () => Record<string, unknown>, private nextId = randomId(),
    private readonly prepare?: () => Promise<unknown>) {}

  /**
   * Peers keep numbering their messages to a node ID after it left a room. A node that returns
   * under the same ID starts from one again and waits about eight seconds for the "missing"
   * messages, so a node that has left a room is replaced by one with a new ID.
   */
  connect() {
    if (this.stale) this.close()
    return this.started ??= this.start().catch((error) => {
      // A failed start must not block later attempts.
      this.close()
      throw error
    })
  }

  private async start() {
    const id = this.nextId
    this.nextId = randomId()
    await this.prepare?.()
    // A short balancing interval lets a late joiner reach every player within a few seconds.
    const node = new MistNode(id, { ...this.config(), aoiRange: 1000, connectionBalancerIntervalSeconds: 1, nodeListIntervalSeconds: 1 })
    node.onEvent((type, fromId, payload, roomId) => {
      if (this.node !== node) return
      for (const receive of this.listeners) receive(type, fromId, payload, roomId)
    })
    await node.init()
    this.node = node
    const [x, y, z] = seat(id)
    const transport: MistTransport = {
      joinRoomAsync: (room) => node.joinRoomAsync(room),
      leaveRoomAsync: (room) => {
        this.stale = true
        return node.leaveRoomAsync(room)
      },
      updatePosition: (_x, _y, _z, room) => node.updatePosition(x, y, z, room),
      // mistlib numbers reliable ordered messages per peer. If one is lost while a link opens or is
      // replaced, the receiver holds back all later ones for eight seconds. The game repeats or
      // tolerates every control message, so it only needs reliability, not that ordering.
      sendMessage: (to, payload, delivery, room) =>
        node.sendMessage(to, payload, to && delivery === DELIVERY_RELIABLE ? DELIVERY_RELIABLE_UNORDERED : delivery, room),
    }
    return { node: transport, id }
  }

  subscribe(listener: MistListener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  stats(): Record<string, unknown> { return this.node?.getStats() ?? {} }

  /** Round trip measured by mistlib's own pings. */
  linkRtt(peer: string) {
    const value = (this.stats().rttMillis as Record<string, unknown> | undefined)?.[peer]
    return typeof value === 'number' ? value : undefined
  }

  /** Leaves every room and frees the page's engine slot. */
  close() {
    this.node?.leaveAllRooms()
    this.node = this.started = undefined
    this.stale = false
  }
}

/** The public Tik-Choco network. Nothing is contacted before the first `connect()`. */
export const publicMist = new MistEngine(() => {
  const config = mistSignalingConfig()
  // The pinned 0.7.1 engine supports the vendored Nostr settings via "nostr".
  return { ...config, signaling: { ...config.signaling, mode: 'nostr' } }
})
