export interface Distribution { count: number; last: number; mean: number; p50: number; p95: number; max: number }
export interface Traffic { messages: number; bytes: number }

/** Statistics over the newest `size` samples; `count` covers every sample. */
export class Samples {
  private readonly values: number[] = []
  private count = 0
  constructor(private readonly size = 512) {}

  add(value: number) { this.values[this.count++ % this.size] = value }

  summary(): Distribution | undefined {
    if (!this.count) return
    const sorted = [...this.values].sort((a, b) => a - b)
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
    return {
      count: this.count, last: this.values[(this.count - 1) % this.size],
      mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
      p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1],
    }
  }
}

export interface Takeover {
  to: string
  epoch: number
  role: 'host' | 'client'
  /** From noticing the loss to hosting, or to the first snapshot of the new host. */
  recoverMs: number
}

/** A change of host as one peer saw it, recorded once that peer knows who the new host is. */
export interface Migration extends Takeover {
  from: string
  /** Time without a snapshot when the host loss was noticed. */
  detectMs: number
  /** Host only: from noticing the loss until every surviving player had sent it an input. */
  convergedMs?: number
  /** Times this peer hosted during the same outage before it gave way to another host. */
  superseded: readonly Takeover[]
}

/** An outage that is not over yet. */
export interface Recovery {
  from: string
  detectMs: number
  /** This peer hosts, but not every survivor has followed it. Another host may still win. */
  tentative?: Takeover
  superseded: readonly Takeover[]
}

export interface RoomMetrics {
  /** Milliseconds since `Room.open()`. */
  sessionMs: number
  /** Milliseconds from `Room.open()` to each step of joining. */
  acquisition: { roomMs?: number; hostMs?: number; welcomeMs?: number; playableMs?: number }
  /**
   * From sending an input to receiving the snapshot that acknowledges it. This includes the
   * host's 64 Hz tick and the wait for the next 32 Hz snapshot, so it exceeds the link RTT.
   */
  ackRttMs?: Distribution
  /** Transport-level round trip to the host as reported by mistlib itself. */
  linkRttMs?: number
  inputs: { sent: number; acked: number }
  /** Client only. `unanswered` counts purchases whose result never arrived. */
  commands: { sent: number; answered: number; unanswered: number }
  snapshots: {
    applied: number
    /** Out of date, for another slot or epoch, or refused by the simulation. */
    refused: number
    /** Snapshots that never arrived, derived from gaps in host ticks. */
    missed: number
    gapMs?: Distribution
    ageMs?: number
  }
  events: {
    sent: number; sentBatches: number; received: number; receivedBatches: number
    stale: number; queued: number
    /** Host only: wait of the oldest event of each batch before it was handed to the transport. */
    queueMs?: Distribution
  }
  /**
   * Ingress messages discarded before reaching the game. `invalid` includes well-formed ones that
   * this peer does not accept in its current role, e.g. a host's broadcast before the WELCOME.
   */
  drops: { rateLimited: number; invalid: number }
  /**
   * Application payloads only: no DTLS, SCTP, ICE, signaling or mistlib overlay bytes.
   * `sent` counts calls handed to the transport (a room broadcast counts once);
   * `received` counts payloads the transport actually delivered.
   */
  payload: { sent: Traffic; received: Traffic }
  migrations: readonly Migration[]
  recovery?: Recovery
}

export class RoomMeter {
  readonly drops = { rateLimited: 0, invalid: 0 }
  readonly payload = { sent: { messages: 0, bytes: 0 }, received: { messages: 0, bytes: 0 } }
  readonly acquisition: RoomMetrics['acquisition'] = {}
  readonly inputs = { sent: 0, acked: 0 }
  readonly commands = { sent: 0, answered: 0, unanswered: 0 }
  readonly events = { sent: 0, sentBatches: 0, received: 0, receivedBatches: 0, stale: 0 }
  readonly migrations: Migration[] = []
  readonly rtt = new Samples()
  readonly queueWait = new Samples()
  private readonly gaps = new Samples()
  private applied = 0
  private refused = 0
  private missed = 0
  private snapshotAt?: number
  private tick?: number
  private loss?: { from: string; at: number; detectMs: number; tentative?: Takeover; superseded: Takeover[] }

  constructor(private readonly openedAt: number) {}

  count(direction: 'sent' | 'received', bytes: number) {
    this.payload[direction].messages++
    this.payload[direction].bytes += bytes
  }

  mark(step: keyof RoomMetrics['acquisition'], now: number) { this.acquisition[step] ??= now - this.openedAt }

  snapshot(tick: number | undefined, now: number, interval: number) {
    if (tick === undefined) {
      this.refused++
      return
    }
    this.applied++
    if (this.snapshotAt !== undefined) this.gaps.add(now - this.snapshotAt)
    if (this.tick !== undefined) this.missed += Math.max(0, Math.floor((tick - this.tick) / interval) - 1)
    this.snapshotAt = now
    this.tick = tick
    this.mark('playableMs', now)
  }

  /** The outage belongs to `migrations`, so the snapshot stream restarts here. */
  hostLost(from: string, now: number) {
    // Losing the next host before its first snapshot prolongs the same outage.
    this.loss ??= { from, at: now, detectMs: this.snapshotAt === undefined ? 0 : now - this.snapshotAt, superseded: [] }
    this.restart()
  }

  restart() { this.snapshotAt = this.tick = undefined }

  /** This peer hosts now. Others may have claimed the match too, so nothing is final yet. */
  tookOver(to: string, epoch: number, now: number) {
    if (this.loss) this.loss.tentative = { to, epoch, role: 'host', recoverMs: now - this.loss.at }
  }

  /** Every survivor plays under this host. */
  converged(now: number) {
    if (this.loss?.tentative) this.settle(this.loss.tentative, now - this.loss.at)
  }

  /** This host gives way to another one. */
  gaveWay(self: string, now: number) {
    if (this.loss?.tentative) {
      this.loss.superseded.push(this.loss.tentative)
      this.loss.tentative = undefined
    } else this.hostLost(self, now)
  }

  /** A client plays again. */
  followed(to: string, epoch: number, now: number) {
    if (this.loss) this.settle({ to, epoch, role: 'client', recoverMs: now - this.loss.at })
  }

  private settle(takeover: Takeover, convergedMs?: number) {
    if (!this.loss) return
    const { from, detectMs, superseded } = this.loss
    this.migrations.push({ from, ...takeover, detectMs, ...(convergedMs !== undefined && { convergedMs }), superseded })
    if (this.migrations.length > 32) this.migrations.shift()
    this.loss = undefined
  }

  report(now: number, queued: number, linkRttMs?: number): RoomMetrics {
    const { loss } = this
    return {
      sessionMs: now - this.openedAt, acquisition: { ...this.acquisition }, ackRttMs: this.rtt.summary(), linkRttMs,
      inputs: { ...this.inputs }, commands: { ...this.commands },
      snapshots: {
        applied: this.applied, refused: this.refused, missed: this.missed, gapMs: this.gaps.summary(),
        ageMs: this.snapshotAt === undefined ? undefined : now - this.snapshotAt,
      },
      events: { ...this.events, queued, queueMs: this.queueWait.summary() },
      drops: { ...this.drops }, payload: { sent: { ...this.payload.sent }, received: { ...this.payload.received } },
      migrations: [...this.migrations],
      recovery: loss && { from: loss.from, detectMs: loss.detectMs, tentative: loss.tentative, superseded: [...loss.superseded] },
    }
  }
}
