import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { eventDelays } from './eventMarks'
import { Samples } from './metrics'
import type { Distribution, RoomMetrics } from './metrics'
import { assertLoopbackRelay } from './mistLocal'
import { randomId } from './mistNode'
import type { MistPeer, PeerOptions } from './mistPeer'
import type { RoomInfo } from './room'
import { agreeOnRoom } from './roomAgreement'
import type { Agreement } from './roomAgreement'

export interface LabOptions {
  /** Headless peers to start. With `hostId` the caller's own peer comes on top. */
  peers: number
  /** Let the lab peers join this node, usually the player's `openLocalMist().id`. Otherwise peer 0 hosts. */
  hostId?: string
  session?: string
  code?: string
  /** Loopback relay. Without it signaling runs inside the browser. */
  relayUrl?: string
  /** Where the hidden frames go. */
  container?: HTMLElement
  /** Address of the built `src/net/mist-peer.html`. */
  pageUrl?: string | URL
  /** Cancels a start that is still running. */
  signal?: AbortSignal
}

/** One disturbance and how long all remaining peers took to be in one match again. */
export interface Convergence extends Agreement {
  cause: 'start' | 'crash' | 'leave' | 'rejoin'
  /** From the disturbance until the lab saw every peer agree. Checked every 10 ms. */
  convergedMs: number
}

export interface LabPeerReport {
  id: string
  name: string
  /** Undefined once the peer was crashed. */
  info?: RoomInfo
  metrics?: RoomMetrics
  error?: string
}

export interface LabReport {
  session: string
  code: string
  peers: LabPeerReport[]
  convergences: readonly Convergence[]
  /**
   * Host simulation to client delivery of fire, hit and kill events, measured on the browser's
   * shared clock. Only events of the current host and epoch, sent after the client had joined.
   */
  combatEventMs?: Distribution
  /** The same for every event, including footsteps that wait for a batch. */
  eventMs?: Distribution
}

interface LabPeer { id: string; name: string; frame?: HTMLIFrameElement; peer?: MistPeer; away?: boolean }

const maxHumans = 6
const { eventKind: kinds } = layout
const combat = new Set<number>([kinds.shot, kinds.hitBody, kinds.hitHead, kinds.kill])
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Runs several real mistlib peers in hidden frames of this page. */
export class MistLab {
  private readonly peers: LabPeer[] = []
  private readonly convergences: Convergence[] = []
  private disturbance?: { cause: Convergence['cause']; at: number }
  private stopping?: Promise<void>
  /** What a start is still waiting for. */
  private missing = 'loading the peer pages'

  private constructor(readonly session: string, readonly code: string, private readonly options: LabOptions) {}

  /**
   * Resolves when every peer is in the room. Loading the frames, opening the nodes and joining
   * share `timeoutMs`. Rejects after cleaning up, with a `TimeoutError` or the signal's reason
   * where one of those ended it.
   */
  static async start(options: LabOptions, timeoutMs = 35_000) {
    const total = options.peers + (options.hostId ? 1 : 0)
    if (!Number.isInteger(options.peers) || options.peers < 1 || total < 2 || total > maxHumans)
      throw new Error('A 3v3 lab needs 2 to 6 peers')
    if (options.relayUrl) assertLoopbackRelay(options.relayUrl)
    options.signal?.throwIfAborted()
    const lab = new MistLab(options.session ?? randomId(), options.code ?? 'MYSTY', options)
    const limit = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])])
    const ended = new Promise<never>((_, reject) => {
      limit.addEventListener('abort', () => reject(limit.reason), { once: true })
    })
    try {
      await Promise.race([lab.launch(timeoutMs), ended])
      // The caller may have cancelled in the very moment the last peer arrived.
      options.signal?.throwIfAborted()
      return lab
    } catch (error) {
      const { missing } = lab
      await lab.stop()
      throw error === limit.reason && !options.signal?.aborted
        ? new DOMException('The Mist lab did not start in time: ' + missing, 'TimeoutError') : error
    }
  }

  private async launch(timeoutMs: number) {
    this.disturb('start')
    await Promise.all(Array.from({ length: this.options.peers }, (_, i) => this.load(i)))
    this.assertRunning()
    this.missing = 'opening the room'
    const hostId = this.options.hostId ?? this.peers[0].id
    await Promise.all(this.peers.map(({ id, peer }) => peer?.open(id === hostId ? { as: 'host' } : { as: 'client', hostId })))
    await this.settled(timeoutMs)
  }

  private assertRunning() { if (this.stopping) throw new Error('The Mist lab was stopped') }
  private disturb(cause: Convergence['cause']) { this.disturbance = { cause, at: performance.now() } }

  private async load(index: number) {
    const entry: LabPeer = { id: 'lab-' + index + '-' + randomId(), name: 'Mist ' + (index + 1) }
    this.peers[index] = entry
    const { session, code, options: { relayUrl } } = this
    const config: PeerOptions = { session, code, relayUrl, peerId: entry.id, name: entry.name }
    const url = new URL(this.options.pageUrl ?? 'src/net/mist-peer.html', document.baseURI)
    url.hash = new URLSearchParams({ peer: JSON.stringify(config) }).toString()
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.title = entry.name
    entry.frame = frame
    await new Promise((done) => {
      frame.onload = done
      frame.src = url.href
      ;(this.options.container ?? document.body).append(frame)
    })
    const ready = frame.contentWindow?.mistPeer
    if (!ready) throw new Error('No Mist peer page at ' + url.pathname)
    const peer = await ready
    this.assertRunning()
    entry.peer = peer
  }

  /**
   * Waits until all peers that did not leave are in one match: same host, epoch, member IDs,
   * slots and teams (see `agreeOnRoom`).
   */
  async settled(timeoutMs = 25_000): Promise<Agreement> {
    const deadline = performance.now() + timeoutMs
    for (;;) {
      this.assertRunning()
      const active = this.peers.flatMap(({ peer, away }) => peer && !away ? [peer] : [])
      for (const { error, info } of active)
        if (error || info.status === 'error' || info.status === 'offline')
          throw new Error('Mist peer failed: ' + (error ?? info.message ?? 'it could not open the room'))
      const agreement = agreeOnRoom(active, this.options.hostId)
      if (typeof agreement !== 'string') {
        if (this.disturbance) {
          const { cause, at } = this.disturbance
          this.disturbance = undefined
          this.convergences.push({ cause, ...agreement, convergedMs: performance.now() - at })
        }
        return agreement
      }
      this.missing = agreement
      if (performance.now() >= deadline)
        throw new Error('Mist peers did not settle: ' + agreement + ' (' + active.map(({ info }) => info.status + '/' + info.humans).join(', ') + ')')
      await wait(10)
    }
  }

  get hostIndex() { return this.peers.findIndex(({ peer }) => peer?.info.status === 'host') }

  /** The simulation as one peer sees it. */
  view(index: number): GameView | undefined { return this.peers[index]?.peer?.view() }

  /** Destroys a peer without any goodbye, like a closed laptop or a crashed tab. */
  crash(index: number) {
    if (!this.peers[index]?.peer) return
    this.disturb('crash')
    this.remove(index)
  }

  private remove(index: number) {
    const entry = this.peers[index]
    entry.frame?.remove()
    entry.frame = entry.peer = undefined
  }

  /** Leaves properly; the peer stays loaded and can `rejoin()`. */
  async leave(index: number) {
    const entry = this.peers[index]
    if (!entry?.peer) return
    this.disturb('leave')
    entry.away = true
    await entry.peer.disconnect()
  }

  /** Returns as a new mistlib node, because a used node ID is slow to reconnect. */
  async rejoin(index: number) {
    const entry = this.peers[index]
    if (!entry?.peer) return
    const known = this.peers[this.hostIndex] ?? this.peers.find(({ peer }) => peer?.info.hostId)
    this.disturb('rejoin')
    entry.away = false
    await entry.peer.open({ as: 'client', hostId: known?.peer?.info.hostId })
  }

  report(): LabReport {
    const all = new Samples(8192)
    const fights = new Samples(8192)
    for (const { kind, ms } of eventDelays(this.peers.flatMap(({ peer }) => peer ?? []))) {
      all.add(ms)
      if (combat.has(kind)) fights.add(ms)
    }
    return {
      session: this.session, code: this.code, convergences: [...this.convergences], combatEventMs: fights.summary(), eventMs: all.summary(),
      peers: this.peers.map(({ id, name, peer }) => ({ id: peer?.info.selfId ?? id, name, info: peer?.info, metrics: peer?.metrics(), error: peer?.error })),
    }
  }

  /** Removes every frame, also those of peers that are still loading or fail to close. Never rejects. */
  stop() {
    return this.stopping ??= this.close()
  }

  private async close() {
    try {
      await Promise.allSettled(this.peers.map(async ({ peer }) => Promise.race([peer?.dispose(), wait(2000)])))
    } finally {
      for (const [index] of this.peers.entries()) this.remove(index)
    }
  }
}
