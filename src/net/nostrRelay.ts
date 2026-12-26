// Minimal NIP-01 relay for private demos and tests. A newcomer finds the others through the
// discovery announcements a relay replays, so the latest one of each connected client is kept
// and disappears with that client. Nothing else is stored. Event signatures are not checked
// here. mistlib verifies and decrypts events itself.

export interface NostrEvent {
  id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string
}
type Filter = Record<string, unknown>

export const discoveryKind = 25049
const maxFrame = 256 * 1024
const maxSubscriptions = 64

function parseEvent(value: unknown): NostrEvent | undefined {
  if (typeof value !== 'object' || value === null) return
  const e = value as Partial<NostrEvent>
  if (typeof e.id === 'string' && typeof e.pubkey === 'string' && typeof e.sig === 'string' &&
      typeof e.content === 'string' && Number.isSafeInteger(e.kind) && Number.isSafeInteger(e.created_at) &&
      Array.isArray(e.tags) && e.tags.every((tag) => Array.isArray(tag) && tag.every((item) => typeof item === 'string')))
    return e as NostrEvent
}

export function matchesFilter(filter: Filter, event: NostrEvent) {
  const includes = (list: unknown, value: unknown) => Array.isArray(list) && list.includes(value)
  for (const [key, wanted] of Object.entries(filter)) {
    if (key === 'ids' && !includes(wanted, event.id)) return false
    if (key === 'authors' && !includes(wanted, event.pubkey)) return false
    if (key === 'kinds' && !includes(wanted, event.kind)) return false
    if (key === 'since' && event.created_at < Number(wanted)) return false
    if (key === 'until' && event.created_at > Number(wanted)) return false
    if (/^#[A-Za-z]$/.test(key) && !event.tags.some((tag) => tag[0] === key[1] && includes(wanted, tag[1]))) return false
  }
  return true
}

/**
 * One relay client. `publish` receives each accepted event; feed events back through `deliver`.
 * `subscribed` asks the owner to deliver the announcements of all clients again.
 */
export class RelayPeer {
  announcement?: NostrEvent
  private readonly subscriptions = new Map<string, Filter[]>()

  constructor(private readonly send: (frame: string) => void, private readonly publish: (event: NostrEvent) => void,
    private readonly subscribed: () => void) {}

  receive(frame: string) {
    let message: unknown
    try { message = frame.length <= maxFrame ? JSON.parse(frame) : undefined } catch { /* Reported below. */ }
    if (!Array.isArray(message)) return this.reply('NOTICE', 'invalid frame')
    const [command, first, ...rest] = message as unknown[]
    if (command === 'EVENT') {
      const event = parseEvent(first)
      if (!event) return this.reply('NOTICE', 'invalid event')
      if (event.kind === discoveryKind) this.announcement = event
      this.reply('OK', event.id, true, '')
      this.publish(event)
    } else if (command === 'REQ' && typeof first === 'string') {
      if (!this.subscriptions.has(first) && this.subscriptions.size >= maxSubscriptions)
        return this.reply('CLOSED', first, 'error: too many subscriptions')
      this.subscriptions.set(first, rest.filter((f): f is Filter => typeof f === 'object' && f !== null))
      this.subscribed()
      this.reply('EOSE', first)
    } else if (command === 'CLOSE' && typeof first === 'string') {
      this.subscriptions.delete(first)
    } else {
      this.reply('NOTICE', 'unsupported command')
    }
  }

  deliver(event: NostrEvent) {
    for (const [id, filters] of this.subscriptions)
      if (filters.some((filter) => matchesFilter(filter, event))) this.reply('EVENT', id, event)
  }

  private reply(...frame: unknown[]) { this.send(JSON.stringify(frame)) }
}
