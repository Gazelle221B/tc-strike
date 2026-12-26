import { layout } from '../game/layout'
import type { GameEvent, GameView } from '../game/layout'
import type { Eliminations } from '../game/highlights'
import { params } from '../game/sim'

export const broadcastCalls = [
  ['welcome', 'Welcome', 0], ['decider', 'Six all', 2.1], ['point', 'Match point', 5.75],
  ['plant', 'Charge live', 7.19], ['clutch', 'One vs three', 9.345], ['double', 'Double', 11.085],
  ['ace', 'Ace', 12.97], ['attack', 'Attack wins', 14.565], ['defense', 'Defense holds', 16.715],
  ['defuse', 'Defused', 18.46], ['finish', 'Finish', 19.86],
] as const
export type CastCue = (typeof broadcastCalls)[number][0]
export const broadcastMarks = [...broadcastCalls.map(c => c[2]), 21.805]
const { phase, eventKind: k, playerFlags: f } = layout

/** The caster follows the match, independent of the selected camera. Seeks do not replay old calls. */
export function broadcastCue(view: GameView, prev: GameView['header'] | undefined,
  events: readonly GameEvent[], kills: Eliminations): CastCue | undefined {
  const { header: h, players } = view
  if (prev?.tick === h.tick) return
  const transition = prev?.roundNo !== h.roundNo || prev.phase !== h.phase
  if (transition && h.phase === phase.live &&
    h.phaseTicksLeft >= (params.round.liveSec - 1) * params.tickRate) {
    if (h.roundNo === 1) return 'welcome'
    const target = params.round.winsRequired - 1
    if (h.scoreAtk === target && h.scoreDef === target) return 'decider'
    if (Math.max(h.scoreAtk, h.scoreDef) === target) return 'point'
  }
  if (transition && h.phase === phase.matchEnd) return 'finish'
  const kill = events.findLast(e => e.kind === k.kill)
  const streak = kill ? kills.count(kill.slotA) : 0
  if (streak >= 3) return 'ace'
  if (transition && h.phase === phase.roundEnd && events.some(e => e.kind === k.roundEnd)) {
    if (h.reason === layout.reason.defuse) return 'defuse'
    return h.winner === layout.winner.atk ? 'attack' : 'defense'
  }
  if (events.some(e => e.kind === k.planted)) return 'plant'
  if (kill) {
    let atk = 0, def = 0
    for (const p of players) if (p.hp > 0) {
      if (p.flags & f.def) def++
      else atk++
    }
    if ((atk === 1 && def === 3) || (atk === 3 && def === 1)) return 'clutch'
    if (streak === 2) return 'double'
  }
}
