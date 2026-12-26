import { layout } from '../game/layout'
import type { GameView, Vec3 } from '../game/layout'
import { mapData, params } from '../game/sim'

const { bombState, interact, phase, playerFlags: flags, reason } = layout

interface CombatRules {
  round: { winsRequired: number; sideSwapAfter: number }
  bomb: { bombSec: number; plantSec: number; defuseSec: number }
  weapons: { damage: number; armorPenetration: number; fireIntervalTicks: number; magazine: number; moveSpeed: number }[]
}

/** The same JSON the simulation runs on, with the extra fields the HUD reads. */
export const rules = params as typeof params & CombatRules

export type Player = GameView['players'][number]
export const isDef = (player?: Player) => Boolean((player?.flags ?? 0) & flags.def)
export const sideName = (def: boolean) => def ? 'Defense' : 'Attack'
export const ARMOR = 10

/** Everything the player reads as "mine" and "theirs". Survives the side swap because it follows the local slot. */
export function perspective(view: GameView) {
  const local = view.players.find((p) => p.slot === view.header.localSlot)
  const def = isDef(local)
  const { scoreAtk, scoreDef } = view.header
  return {
    local, def,
    allies: view.players.filter((p) => isDef(p) === def),
    enemies: view.players.filter((p) => isDef(p) !== def),
    allyScore: def ? scoreDef : scoreAtk,
    enemyScore: def ? scoreAtk : scoreDef,
  }
}

const waypoints = (mapData as typeof mapData & { waypoints?: { id: string; x: number; z: number }[] }).waypoints ?? []
const walls = mapData.solids.filter(({ min, max }) => max[1] - min[1] >= 3)
const places: Record<string, string> = {
  atk_spawn: 'Attacker Spawn', def_spawn: 'Defender Spawn',
  lobby_mid: 'Mid Lobby', lobby_w: 'West Lobby', lobby_e: 'East Lobby',
  mid_s: 'Mid South', mid_c: 'Mid', mid_x: 'Mid Cross', ct_mid: 'Mid North',
  alley_e: 'Northeast Alley', alley_w: 'Northwest Alley', a_back: 'A Back', b_back: 'B Back',
  a_site: 'A Front', b_site: 'B Front', short_e: 'A Short', short_w: 'A Short',
  a_gate_n: 'A Gate', a_gate_s: 'A Long', long_s: 'A Long',
  tunnel_s: 'B Tunnel', tunnel_n: 'B Tunnel', b_entry: 'B Entry', win_w: 'B Window', win_e: 'B Window',
}

function crossesWall(x: number, z: number, toX: number, toZ: number) {
  return walls.some(({ min, max }) => {
    let near = 0
    let far = 1
    for (const [from, to, low, high] of [[x, toX, min[0], max[0]], [z, toZ, min[2], max[2]]]) {
      const delta = to - from
      if (Math.abs(delta) < 1e-6) {
        if (from < low || from > high) return false
        continue
      }
      const a = (low - from) / delta
      const b = (high - from) / delta
      near = Math.max(near, Math.min(a, b))
      far = Math.min(far, Math.max(a, b))
      if (near > far) return false
    }
    return true
  })
}

export const siteAt = ([x, , z]: Vec3) =>
  mapData.sites.find(({ bounds: [west, east, north, south] }) => x >= west && x <= east && z >= north && z <= south)?.id

/** Callout from the map's own sites and waypoints, ignoring waypoints on the far side of a wall. */
export function callout(position: Vec3): string {
  const site = siteAt(position)
  if (site) return site + ' Site'
  const [x, , z] = position
  const nearest = waypoints.filter(({ id }) => id in places)
    .map((point) => ({ ...point, distance: Math.hypot(point.x - x, point.z - z) }))
    .sort((a, b) => a.distance - b.distance)
  const best = nearest.find((point) => !crossesWall(x, z, point.x, point.z)) ?? nearest[0]
  return best ? places[best.id] : mapData.displayName
}

export type Tone = 'normal' | 'alert' | 'self'
/** One line telling this player what to do now. Never reveals the carrier or a live defuse to the other side. */
export function objective(view: GameView, name: (slot: number) => string): { text: string; tone: Tone } {
  const { header: h } = view
  const { def, local } = perspective(view)
  const alive = (local?.hp ?? 0) > 0
  if (h.phase === phase.bombPlanted) {
    const place = callout(h.bombPosition)
    if (!def) return { text: 'Protect the bomb at ' + place, tone: 'normal' }
    if (h.defuseProgress > 0 && view.view.interact !== interact.defuse) return { text: 'Ally defusing at ' + place, tone: 'self' }
    return { text: 'Defuse the bomb at ' + place, tone: 'alert' }
  }
  if (h.phase === phase.live && h.bombState === bombState.dropped) {
    const place = callout(h.bombPosition)
    return def ? { text: 'Guard the dropped bomb at ' + place, tone: 'normal' } : { text: 'Recover the bomb at ' + place, tone: 'alert' }
  }
  if (def) return { text: 'Hold A and B', tone: 'normal' }
  if (h.phase === phase.live && h.bombSlot !== layout.none) {
    if (h.bombSlot === h.localSlot && alive) {
      const site = siteAt(view.local.position)
      return { text: site ? 'Plant the bomb at ' + site + ' Site' : 'You have the bomb. Plant at A or B', tone: 'self' }
    }
    return { text: h.plantProgress > 0 ? 'Cover ' + name(h.bombSlot) + ', planting now' : 'Escort ' + name(h.bombSlot) + ' with the bomb', tone: 'normal' }
  }
  return { text: 'Plant the bomb at A or B', tone: 'normal' }
}

/** Win/defeat from the local player's side, with the actual reason sent by the simulation. */
export function roundResult(view: GameView) {
  const { winner, reason: why } = view.header
  if (winner === layout.winner.none) return undefined
  const won = (winner === layout.winner.def) === perspective(view).def
  const text = {
    [reason.elimination]: won ? 'Enemy team eliminated' : 'Your team was eliminated',
    [reason.time]: won ? 'Sites held until time ran out' : 'Time ran out before the plant',
    [reason.explosion]: won ? 'Bomb detonated' : 'Bomb was not defused in time',
    [reason.defuse]: won ? 'Bomb defused' : 'Enemy defused the bomb',
  }[why] ?? ''
  return { won, text }
}

export const sideSwapped = (view: GameView) =>
  view.header.phase === phase.buy && view.header.roundNo === rules.round.sideSwapAfter + 1

const armoredBodyShots = (id: number) => {
  const weapon = rules.weapons[id]
  return Math.ceil(100 / Math.max(1, Math.round(weapon.damage * weapon.armorPenetration)))
}

export interface Stat { key: string; label: string; value: number; text: string; fill: number; delta: number; better: number }
/** Close-range numbers computed from the simulation parameters, compared with the weapon in hand. */
export function weaponStats(id: number, heldId: number): Stat[] {
  const guns = rules.weapons.slice(1).map((_, index) => index + 1)
  const stat = (key: string, label: string, read: (id: number) => number, lowerIsBetter = false, digits = 0): Stat => {
    const value = Number(read(id).toFixed(digits))
    const delta = Number((value - Number(read(heldId).toFixed(digits))).toFixed(digits))
    const all = guns.map(read)
    const fill = lowerIsBetter ? Math.min(...all) / value : value / Math.max(...all)
    return { key, label, value, text: value.toFixed(digits), fill, delta, better: Math.sign(delta) * (lowerIsBetter ? -1 : 1) }
  }
  return [
    stat('shots', 'Shots to kill', armoredBodyShots, true),
    stat('rate', 'Rounds/min', (n) => rules.tickRate * 60 / rules.weapons[n].fireIntervalTicks),
    stat('magazine', 'Magazine', (n) => rules.weapons[n].magazine),
    stat('speed', 'Speed m/s', (n) => rules.weapons[n].moveSpeed, false, 1),
  ]
}

/** Mirrors the simulation's auto-buy rule so the button can say what it will do. */
export function recommendation(money: number, armor: number): number[] {
  const primary = [4, 3, 2].find((id) => money >= params.weapons[id].price)
  const left = money - (primary ? params.weapons[primary].price : 0)
  return [...primary ? [primary] : [], ...armor < 100 && left >= params.economy.armorPrice ? [ARMOR] : []]
}

export const itemName = (id: number) => id === ARMOR ? 'Armor' : params.weapons[id]?.name ?? '—'
