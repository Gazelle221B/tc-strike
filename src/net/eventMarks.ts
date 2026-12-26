import type { RoomInfo } from './room'

/** When a peer produced (host) or received (client) an event, in milliseconds since the Unix epoch. */
export interface EventMark {
  key: string
  kind: number
  at: number
  /** The host and epoch this peer was playing under. */
  hostId: string
  epoch: number
  sent: boolean
}

export interface MarkedPeer {
  info: Pick<RoomInfo, 'status' | 'hostId' | 'epoch'>
  marks: readonly EventMark[]
  /** When a client got its first snapshot. */
  syncedAt?: number
}

export const eventKey = (record: Uint8Array) => record.join()

/**
 * One-way delays from the current host to its current clients. Records carry a 16-bit tick that
 * wraps and that a new host counts again from its checkpoint, so equal bytes are only the same
 * event under the same host and epoch, and the newest one sent before the arrival counts.
 */
export function eventDelays(peers: readonly MarkedPeer[]) {
  const delays: { kind: number; ms: number }[] = []
  for (const host of peers) {
    const { hostId, epoch, status } = host.info
    if (status !== 'host') continue
    const current = (mark: EventMark, sent: boolean) => mark.sent === sent && mark.hostId === hostId && mark.epoch === epoch
    const sent = new Map<string, number[]>()
    for (const mark of host.marks) {
      if (!current(mark, true)) continue
      const times = sent.get(mark.key)
      if (times) times.push(mark.at)
      else sent.set(mark.key, [mark.at])
    }
    for (const client of peers) {
      const { info, syncedAt } = client
      if (info.status !== 'client' || info.hostId !== hostId || info.epoch !== epoch || syncedAt === undefined) continue
      for (const mark of client.marks) {
        const from = current(mark, false) ? sent.get(mark.key)?.findLast((at) => at <= mark.at) : undefined
        // A late joiner also receives the gadgets used before it came. That is history, not delay.
        if (from !== undefined && from >= syncedAt) delays.push({ kind: mark.kind, ms: mark.at - from })
      }
    }
  }
  return delays
}
