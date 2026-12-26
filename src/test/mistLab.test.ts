import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { eventDelays } from '../net/eventMarks'
import type { EventMark, MarkedPeer } from '../net/eventMarks'
import { MistLab } from '../net/mistLab'
import type { Member } from '../net/protocol'
import { agreeOnRoom } from '../net/roomAgreement'
import type { ObservedPeer } from '../net/roomAgreement'
import { initialRoom } from '../net/room'
import type { RoomInfo } from '../net/room'

const mark = (key: string, at: number, sent: boolean, hostId = 'a', epoch = 0): EventMark =>
  ({ key, kind: layout.eventKind.shot, at, sent, hostId, epoch })
const hosting = (marks: EventMark[], hostId = 'a', epoch = 0): MarkedPeer => ({ info: { status: 'host', hostId, epoch }, marks })
const playing = (marks: EventMark[], syncedAt = 0, hostId = 'a', epoch = 0): MarkedPeer =>
  ({ info: { status: 'client', hostId, epoch }, marks, syncedAt })
const delays = (...peers: MarkedPeer[]) => eventDelays(peers).map(({ ms }) => ms)

it('only compares events of the same host, epoch and direction', () => {
  expect(delays(hosting([mark('x', 100, true)]), playing([mark('x', 103, false)]))).toEqual([3])
  // The new host received the same bytes as a client before it took over.
  expect(delays(hosting([mark('x', 100, false)], 'b', 1), playing([mark('x', 103, false, 'b', 1)], 0, 'b', 1))).toEqual([])
  expect(delays(hosting([mark('x', 100, true)]), playing([mark('x', 103, true)]))).toEqual([])
  // Leftovers of an earlier epoch or of a rival host in the same epoch.
  expect(delays(hosting([mark('x', 100, true, 'b', 0)], 'b', 1), playing([mark('x', 9000, false, 'b', 1)], 0, 'b', 1))).toEqual([])
  expect(delays(hosting([mark('x', 100, true, 'b', 1)], 'b', 1), playing([mark('x', 103, false, 'c', 1)], 0, 'b', 1))).toEqual([])
  expect(delays(hosting([mark('x', 100, true, 'b', 1)], 'b', 1), playing([mark('x', 103, false, 'b', 1)], 0, 'c', 1))).toEqual([])
})

it('never reports a negative delay, an old twin or history sent to a late joiner', () => {
  expect(delays(hosting([mark('x', 100, true)]), playing([mark('x', 99, false)]))).toEqual([])
  // The 16-bit tick wraps after 17 minutes, so equal bytes can return.
  const wrap = 1_024_000
  expect(delays(hosting([mark('x', 100, true), mark('x', 100 + wrap, true)]),
    playing([mark('x', 102, false), mark('x', 105 + wrap, false)]))).toEqual([2, 5])
  expect(delays(hosting([mark('scan', 100, true), mark('x', 9000, true)]),
    playing([mark('scan', 8000, false), mark('x', 9001, false)], 7990))).toEqual([1])
})

const members = (ids: string[], change: Partial<Member>[] = []): Member[] => Array.from({ length: 6 }, (_, slot) => {
  const id = ids[slot] ?? ''
  return { slot, id, name: id || 'BOT', team: slot < 3 ? 0 : 1, bot: !id, ...change[slot] } as Member
})
function seen(id: string, slot: number, ids: string[], over: Partial<RoomInfo> = {}, view: { epoch?: number; localSlot?: number } | null = {}): ObservedPeer {
  const info: RoomInfo = { ...initialRoom, status: ids[0] === id ? 'host' : 'client', selfId: id, hostId: ids[0], epoch: 257,
    localSlot: slot, humans: ids.length, members: members(ids), ...over }
  return { info, view: () => view === null ? undefined : { header: { epoch: 1, localSlot: slot, ...view },
    players: Array.from({ length: 6 }, (_, s) => ({ slot: s, flags: s < 3 ? 0 : layout.playerFlags.def })) } as unknown as GameView }
}

it('accepts a room only when host, epoch, IDs, slots and teams all match', () => {
  const ids = ['a', 'b']
  const a = seen('a', 0, ids)
  expect(agreeOnRoom([a, seen('b', 1, ids)])).toEqual({ hostId: 'a', epoch: 257 })
  const swap = [{ team: 1 }, {}, {}, { team: 0 }] as Partial<Member>[]
  for (const [other, problem] of [
    [seen('b', 1, ids, { hostId: 'b', status: 'host' }), 'another host'],
    [seen('b', 1, ids, { epoch: 1 }), 'epoch'],
    [seen('b', 1, ids, { status: 'migrating' }), 'migrating'],
    [seen('b', 1, ids, { status: 'host' }), 'wrong role'],
    // The same number of humans, but not the same people, slots or teams.
    [seen('b', 1, ids, { members: members(['a', 'x']) }), 'another roster'],
    [seen('b', 2, ids, { members: members(['a', '', 'b']) }), 'another roster'],
    [seen('b', 1, ids, { members: members(ids, swap) }), 'another roster'],
    [seen('b', 2, ids), 'not in slot 2'],
    [seen('b', 1, ids, {}, null), 'no snapshot'],
    [seen('b', 1, ids, {}, { epoch: 0 }), 'another match'],
    [seen('b', 1, ids, {}, { localSlot: 3 }), 'another match'],
  ] as const) expect(agreeOnRoom([a, other]), problem).toContain(problem)
  // Rosters agree with each other, but not with the simulation (halftime).
  const late = { members: members(ids, swap) }
  expect(agreeOnRoom([seen('a', 0, ids, late), seen('b', 1, ids, late)])).toContain('another team')
  // Everyone still lists a peer that crashed.
  const three = ['a', 'b', 'c']
  expect(agreeOnRoom([seen('b', 1, three), seen('c', 2, three)])).toBe('the host is gone')
  expect(agreeOnRoom([seen('a', 0, three), seen('b', 1, three)])).toContain('someone who is gone')
  expect(agreeOnRoom([seen('b', 1, three), seen('c', 2, three)], 'a')).toEqual({ hostId: 'a', epoch: 257 })
  expect(agreeOnRoom([])).toBe('no peers')
})

/** A frame whose page behaves as `page` says. */
class Frame {
  hidden = false
  title = ''
  src = ''
  removed = false
  onload?: () => void
  contentWindow?: { mistPeer?: Promise<unknown> }
  remove() { this.removed = true }
}
let frames: Frame[] = []
let page: (frame: Frame, index: number) => void
const container = { append: (frame: Frame) => {
  frames.push(frame)
  const index = frames.length - 1
  queueMicrotask(() => page(frame, index))
} } as unknown as HTMLElement
beforeEach(() => {
  frames = []
  vi.stubGlobal('document', { baseURI: 'http://127.0.0.1/', createElement: () => new Frame() })
})
afterEach(() => { vi.unstubAllGlobals() })

/** Peers that agree on one room as soon as all have opened it. */
function room(count: number, change: (index: number) => object = () => ({})) {
  const ids: string[] = []
  const peers = Array.from({ length: count }, (_, i) => {
    const peer = {
      opened: false, marks: [], dispose: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), metrics: () => ({}),
      open: async () => { peer.opened = true },
      get info() { return peer.opened ? seen(ids[i], i, ids).info : initialRoom },
      view: () => seen(ids[i], i, ids).view(),
    }
    return Object.defineProperties(peer, Object.getOwnPropertyDescriptors(change(i))) as typeof peer
  })
  page = (frame, i) => {
    ids[i] = (JSON.parse(new URLSearchParams(new URL(frame.src).hash.slice(1)).get('peer')!) as { peerId: string }).peerId
    frame.contentWindow = { mistPeer: Promise.resolve(peers[i]) }
    frame.onload?.()
  }
  return peers
}
const never = () => new Promise<never>(() => {})
const start = (timeoutMs = 60, signal?: AbortSignal) => MistLab.start({ peers: 2, container, signal }, timeoutMs)
const allRemoved = () => frames.length === 2 && frames.every((frame) => frame.removed)

it('starts, reports how long it took to converge and stops once', async () => {
  const peers = room(2)
  const lab = await start(1000)
  expect(lab.report().convergences).toMatchObject([{ cause: 'start', epoch: 257 }])
  await lab.settled()
  expect(lab.report().convergences).toHaveLength(1)
  await Promise.all([lab.stop(), lab.stop()])
  expect(peers.map((p) => p.dispose.mock.calls.length)).toEqual([1, 1])
  expect(allRemoved()).toBe(true)
  await expect(lab.settled()).rejects.toThrow('stopped')
})

it.each([
  ['the page never loads', () => { page = () => {} }, 'loading'],
  ['the peer never gets ready', () => { page = (frame) => { frame.contentWindow = { mistPeer: never() }; frame.onload?.() } }, 'loading'],
  ['a node never opens', () => { room(2, (i) => i ? { open: never } : {}) }, 'opening'],
  ['a peer never joins', () => { room(2, (i) => i ? { info: { ...initialRoom, status: 'joining' } } : {}) }, 'no host|joining'],
])('one timeout covers a start in which %s', async (_name, prepare, missing) => {
  prepare()
  const error = await start().then(() => undefined, (e: unknown) => e as Error)
  expect(error).toMatchObject({ name: 'TimeoutError', message: expect.stringMatching(missing) })
  expect(allRemoved()).toBe(true)
})

it('cancels a start at once and ignores a peer that gets ready afterwards', async () => {
  const [peer] = room(2)
  const ready: ((value: unknown) => void)[] = []
  page = (frame) => {
    frame.contentWindow = { mistPeer: new Promise((done) => ready.push(done)) }
    frame.onload?.()
  }
  const cancel = new AbortController()
  const starting = start(60_000, cancel.signal)
  await vi.waitFor(() => expect(ready).toHaveLength(2))
  cancel.abort()
  await expect(starting).rejects.toMatchObject({ name: 'AbortError' })
  expect(allRemoved()).toBe(true)
  for (const done of ready) done(peer)
  await new Promise((done) => setTimeout(done, 20))
  expect(peer.opened).toBe(false)

  await expect(start(1000, cancel.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(frames).toHaveLength(2)
})

it('keeps the first failure and removes every frame when peers fail to close', async () => {
  room(2, (i) => ({
    ...(!i && { open: async () => { throw new Error('no WebRTC') } }),
    dispose: i ? () => { throw new Error('gone') } : async () => { throw new Error('busy') },
  }))
  await expect(start(1000)).rejects.toThrow('no WebRTC')
  expect(allRemoved()).toBe(true)

  frames = []
  room(2, () => ({ dispose: async () => { throw new Error('busy') } }))
  const lab = await start(1000)
  await expect(lab.stop()).resolves.toBeUndefined()
  expect(allRemoved()).toBe(true)
})

it('fails at once when a peer dies or falls back to offline', async () => {
  room(2, (i) => i ? { info: { ...initialRoom, status: 'error', message: 'Could not connect to the room.' } } : {})
  await expect(start(5000)).rejects.toThrow('Could not connect')
  frames = []
  room(2, (i) => i ? {} : { info: initialRoom })
  await expect(start(5000)).rejects.toThrow('could not open')
  expect(allRemoved()).toBe(true)
})
