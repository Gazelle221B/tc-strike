import { setLogLevel } from '@tik-choco/mistlib-web'
import { installLocalRelay, localRelayUrl } from './localRelay'
import { MistEngine, randomId } from './mistNode'
import { discoveryKind } from './nostrRelay'
import type { Network } from './room'

export interface LocalMistOptions {
  /** Peers only meet when they share this value. */
  session: string
  /** Node ID until the first departure from a room. Later ones are random. */
  peerId?: string
  /** A relay on this machine, e.g. `node scripts/mist-relay.mjs`. Without it signaling stays inside the browser. */
  relayUrl?: string
}

export interface LocalMist {
  /** The node ID that the first `Room.open()` will use. */
  readonly id: string
  /** Pass this to `new Room(...)` as its fourth argument. */
  readonly network: Network
  /** Raw statistics of this page's mistlib engine. */
  stats(): Record<string, unknown>
  /** Leaves all rooms and frees the page's engine slot. */
  close(): void
}

export function assertLoopbackRelay(value: string) {
  const { protocol, hostname } = new URL(value)
  if (protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname))
    throw new Error('A local Mist demo only accepts a ws:// relay on this machine')
}

/** Everything that could reach another machine is replaced: no public relays, relay list or STUN servers. */
export function localMistConfig(session: string, relay: string) {
  return {
    signaling: {
      mode: 'nostr',
      nostr: { relays: [relay], discoveryKind, messageKind: 25050,
        // Peers that left stay candidates for this long, which matters when a demo restarts often.
        ttlSeconds: 30,
        inviteSalt: 'tc-strike-local', inviteCode: session },
    },
    iceServers: [],
  }
}

/**
 * A real mistlib node whose signaling never leaves this machine. mistlib allows one node per
 * page, so every further peer needs its own frame or tab, and a page that already used the
 * public network has to call `publicMist.close()` first.
 */
export function openLocalMist({ session, peerId = randomId(), relayUrl }: LocalMistOptions): LocalMist {
  if (!session) throw new Error('A local Mist demo needs a session')
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(peerId)) throw new Error('Invalid Mist node ID')
  if (relayUrl) assertLoopbackRelay(relayUrl)
  let uninstall: (() => void) | undefined
  const engine = new MistEngine(() => localMistConfig(session, relayUrl ?? localRelayUrl(session)), peerId, () => {
    if (!relayUrl) uninstall ??= installLocalRelay()
    return setLogLevel('warn')
  })
  return {
    id: peerId,
    network: {
      connect: () => engine.connect(), subscribe: (listener) => engine.subscribe(listener),
      now: () => performance.now(), wallTime: () => Date.now(), linkRtt: (id) => engine.linkRtt(id),
      transport: { engine: 'mistlib', signaling: relayUrl ? 'loopback-nostr' : 'in-page-nostr' },
    },
    stats: () => engine.stats(),
    close: () => {
      engine.close()
      uninstall?.()
      uninstall = undefined
    },
  }
}
