import { roomCode } from '../net/room'

/** Public fragments are portable under the repository subpath and never start a test or join a room. */
const links = {
  lab: 'lab', rendering: 'graphics', simulation: 'compute', mist: 'network', sound: 'sound',
  armory: 'armory', range: 'range', replays: 'results', guide: 'guide', credits: 'credits', showmatch: 'showmatch',
} as const
export type Destination = (typeof links)[keyof typeof links] | 'home' | 'squad' | 'settings'
type Entry = { page: Destination; preview?: 'decider' | 'showmatch' }

export function inviteCode(hash = location.hash) {
  const raw = new URLSearchParams(hash.slice(1)).get('room')
  return raw ? roomCode(raw) : undefined
}

export function entryFor(hash: string): Entry {
  if (inviteCode(hash)) return { page: 'squad' }
  const key = hash.slice(1)
  if (key === 'decider' || key === 'showmatch') return { page: 'showmatch', preview: key }
  return { page: Object.hasOwn(links, key) ? links[key as keyof typeof links] : 'home' }
}

/** The address identifies the exhibit, never a live game state or an exported match. */
export function replaceEntry(page: Destination) {
  if (page === 'settings' || (page === 'squad' && inviteCode())) return
  const key = Object.entries(links).find(([, p]) => p === page)?.[0]
  const url = new URL(location.href)
  url.hash = key ?? ''
  if (url.href !== location.href) {
    try { history.replaceState(history.state, '', url) } catch { /* Some embedded previews have an opaque origin. */ }
  }
}
