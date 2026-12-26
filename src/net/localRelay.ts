import { RelayPeer } from './nostrRelay'
import type { NostrEvent } from './nostrRelay'

// ".invalid" never resolves (RFC 2606), so a missing facade fails instead of leaking.
const origin = 'ws://mist-local.invalid/'

const whoIsThere = 'who-is-there'

export const localRelayUrl = (session: string) => origin + encodeURIComponent(session)

/**
 * A WebSocket whose far end is a Nostr relay living in this page. Every page of
 * the same origin and session shares events over a BroadcastChannel, so mistlib
 * can do its real signaling handshake without any server.
 */
class LocalRelaySocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readonly protocol = ''
  readonly extensions = ''
  readonly bufferedAmount = 0
  binaryType: BinaryType = 'blob'
  readyState = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  private readonly channel: BroadcastChannel
  private readonly relay: RelayPeer

  constructor(readonly url: string) {
    super()
    this.channel = new BroadcastChannel(url)
    this.relay = new RelayPeer(
      (frame) => queueMicrotask(() => { if (this.readyState === 1) this.emit(new MessageEvent('message', { data: frame })) }),
      (event) => {
        this.channel.postMessage(event)
        this.relay.deliver(event)
      },
      () => this.channel.postMessage(whoIsThere))
    this.channel.onmessage = ({ data }: MessageEvent<NostrEvent | typeof whoIsThere>) => {
      if (this.readyState !== 1) return
      if (data !== whoIsThere) this.relay.deliver(data)
      else if (this.relay.announcement) this.channel.postMessage(this.relay.announcement)
    }
    queueMicrotask(() => {
      if (this.readyState) return
      this.readyState = 1
      this.emit(new Event('open'))
    })
  }

  send(data: string | ArrayBufferLike | ArrayBufferView) {
    if (this.readyState === 0) throw new DOMException('Socket is still connecting', 'InvalidStateError')
    if (this.readyState !== 1) return
    this.relay.receive(typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer))
  }

  close(code = 1000, reason = '') {
    if (this.readyState >= 2) return
    this.readyState = 2
    this.channel.close()
    queueMicrotask(() => {
      this.readyState = 3
      this.emit(new CloseEvent('close', { code, reason, wasClean: true }))
    })
  }

  private emit(event: Event) {
    const handler = this[('on' + event.type) as 'onopen'] as ((event: Event) => void) | null
    handler?.call(this, event)
    this.dispatchEvent(event)
  }
}

/** Routes only `localRelayUrl()` addresses to the in-page relay; other sockets are untouched. */
export function installLocalRelay() {
  const Native = globalThis.WebSocket
  const Routed = new Proxy(Native, {
    construct: (target, args: [string | URL, (string | string[])?]) =>
      String(args[0]).startsWith(origin) ? new LocalRelaySocket(String(args[0])) : new target(...args),
  })
  globalThis.WebSocket = Routed
  return () => { if (globalThis.WebSocket === Routed) globalThis.WebSocket = Native }
}
