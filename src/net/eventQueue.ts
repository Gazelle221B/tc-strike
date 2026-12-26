import { layout } from '../game/layout'

const kinds = layout.eventKind
/** Sounds and markers that may wait for the next batch. Every other kind is sent at once. */
const ambient = new Set<number>([kinds.footstep, kinds.land, kinds.reloadStart, kinds.bombBeep])
const maxBatch = 32

// Receivers discard EVENTS above their token bucket, even though the channel is reliable, so
// the sender has to stay below it. Older builds accept 5/s with a burst of 5 and newer ones
// 40/s with a burst of 40. The slack absorbs batches that arrive bunched together.
const budgets = { legacy: { rate: 5, burst: 2 }, fast: { rate: 20, burst: 4 } }

export interface EventBatch { count: number; records: Uint8Array; waitedMs: number }

/** Outgoing events for one client. */
export class EventQueue {
  private readonly pending: { record: Uint8Array; at: number }[] = []
  private readonly budget: { rate: number; burst: number }
  private credits: number
  private refilledAt = 0
  private sentAt = -Infinity
  private urgent = false

  constructor(fast: boolean) {
    this.budget = fast ? budgets.fast : budgets.legacy
    this.credits = this.budget.burst
  }

  get length() { return this.pending.length }

  push(record: Uint8Array, now: number) {
    this.pending.push({ record, at: now })
    if (!ambient.has(record[layout.event.kind])) this.urgent = true
  }

  take(now: number): EventBatch | undefined {
    const { rate, burst } = this.budget
    this.credits = Math.min(burst, this.credits + Math.max(0, now - this.refilledAt) * rate / 1000)
    this.refilledAt = now
    if (!this.pending.length || this.credits < 1 - 1e-6 || (!this.urgent && now - this.sentAt < 1000 / rate)) return
    this.credits = Math.max(0, this.credits - 1)
    this.sentAt = now
    const batch = this.pending.splice(0, maxBatch)
    this.urgent = this.pending.some(({ record }) => !ambient.has(record[layout.event.kind]))
    const size = layout.event.size
    const records = new Uint8Array(batch.length * size)
    batch.forEach(({ record }, i) => records.set(record, i * size))
    return { count: batch.length, records, waitedMs: now - batch[0].at }
  }
}

/**
 * Reliable Mist messages can overtake the snapshot or checkpoint, and the host repeats
 * charges to repair missed joins. Wait for the matching round and play each charge once.
 * Only one round is compared at a time, well within the half-range of a 16-bit tick.
 */
export class EventInbox {
  private start?: number
  private round?: number
  private playing?: number
  private tick = 0
  private readonly seen = new Set<number>()
  private readonly pending = new Map<number, Uint8Array>()

  constructor(private readonly deliver: (records: Uint8Array) => void) {}

  reset() {
    this.start = this.round = this.playing = undefined
    this.tick = 0
    this.seen.clear()
    this.pending.clear()
  }

  checkpoint(start: number, round: number) {
    if (start !== this.start) this.seen.clear()
    this.start = start
    this.round = round
    this.flush()
  }

  snapshot(tick: number, round: number, phase: number) {
    this.tick = tick
    this.playing = phase === layout.phase.buy ? undefined : round
    this.flush()
  }

  private get ready() {
    return this.start !== undefined && this.tick >= this.start && this.playing === this.round
  }

  private flush() {
    if (!this.pending.size || !this.ready) return
    for (const record of this.pending.values()) this.receive(record)
    this.pending.clear()
  }

  receive(records: Uint8Array) {
    const e = layout.event
    const view = new DataView(records.buffer, records.byteOffset, records.byteLength)
    let from = 0
    for (let at = 0; at < records.length; at += e.size) {
      const stamp = view.getUint16(at + e.tickLo, true)
      const kind = records[at + e.kind]
      const stale = this.start !== undefined && ((stamp - this.start) & 0xffff) >= 0x8000
      if (!stale) {
        if (kind < kinds.scan || kind > kinds.disarm) continue
        const reveal = kind === kinds.reveal
        const key = kind * layout.maxSlots + records[at + (reveal ? e.slotB : e.slotA)]
        if (!this.ready) {
          // Bounded to one record per charge, disarm, and reveal target.
          this.pending.set(key, records.slice(at, at + e.size))
        } else if (reveal || !this.seen.has(key)) {
          if (!reveal) this.seen.add(key)
          continue
        }
      }
      if (from < at) this.deliver(records.subarray(from, at))
      from = at + e.size
    }
    if (from < records.length) this.deliver(records.subarray(from))
  }
}
