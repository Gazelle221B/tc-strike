import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import type { RoomInfo } from './room'

export interface ObservedPeer { info: RoomInfo; view(): GameView | undefined }
export interface Agreement { hostId: string; epoch: number }

/**
 * Checks that all peers are in one match: the same host, epoch and roster, every player in the
 * slot and team that its own simulation shows, and nobody in the roster who is not here.
 * Returns the first difference as text. `outsider` is a player whose own state is unknown.
 */
export function agreeOnRoom(peers: readonly ObservedPeer[], outsider?: string): Agreement | string {
  if (!peers.length) return 'no peers'
  const [{ info: first }] = peers
  const { hostId, epoch } = first
  if (hostId === undefined || epoch === undefined) return 'no host'
  const roster = (info: RoomInfo) => info.members.map((m) => [m.slot, m.team, m.bot ? 'bot' : m.id].join('/')).sort().join(' ')
  const players = roster(first)
  for (const [i, { info }] of peers.entries()) {
    if (info.status !== 'host' && info.status !== 'client') return 'peer ' + i + ' is ' + info.status
    if (info.hostId !== hostId) return 'peer ' + i + ' has another host'
    if (info.epoch !== epoch) return 'peer ' + i + ' is in epoch ' + info.epoch + ' instead of ' + epoch
    if ((info.status === 'host') !== (info.selfId === hostId)) return 'peer ' + i + ' has the wrong role'
    if (roster(info) !== players) return 'peer ' + i + ' has another roster'
    if (!info.members.some((m) => !m.bot && m.id === info.selfId && m.slot === info.localSlot))
      return 'peer ' + i + ' is not in slot ' + info.localSlot
  }
  const present = new Set(peers.map(({ info }) => info.selfId))
  if (present.size !== peers.length) return 'two peers share an ID'
  if (!present.has(hostId) && hostId !== outsider) return 'the host is gone'
  const stranger = first.members.find((m) => !m.bot && !present.has(m.id) && m.id !== outsider)
  if (stranger) return 'slot ' + stranger.slot + ' belongs to someone who is gone'
  if (!first.members.some((m) => !m.bot && m.id === hostId)) return 'the host has no slot'
  for (const [i, peer] of peers.entries()) {
    const view = peer.view()
    if (!view) return 'peer ' + i + ' has no snapshot'
    if (view.header.epoch !== (epoch & 0xff) || view.header.localSlot !== peer.info.localSlot)
      return 'peer ' + i + ' simulates another match'
    for (const p of view.players) {
      const team = p.flags & layout.playerFlags.def ? 1 : 0
      if (first.members.find((m) => m.slot === p.slot)?.team !== team) return 'peer ' + i + ' sees slot ' + p.slot + ' on another team'
    }
  }
  return { hostId, epoch }
}
