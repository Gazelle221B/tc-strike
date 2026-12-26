import type { Vec3 } from '../game/layout'
import { layout } from '../game/layout'
import { Game } from '../game/pkg/cs_core.js'
import { mapData, params } from '../game/sim'

/** Solids the range adds to the lane. The venue draws exactly these boxes. */
export const booth: { id: string; min: Vec3; max: Vec3 }[] = [
  { id: 'RANGE_COUNTER', min: [18, 0, 13.35], max: [26, 0.95, 13.7] },
  { id: 'RANGE_RAIL', min: [18, 0, 16], max: [26, 1.1, 16.2] },
]
export const standing: [number, number] = [22, 14.85]

/**
 * The match simulation with range housekeeping: everyone starts at the firing line, money and
 * reserve ammo are no object and the round outlasts the drill. Weapon handling is untouched.
 */
export function rangeRules() {
  const spawns = { atk: Array(5).fill(standing), def: Array(5).fill([-24, -22]) }
  return {
    params: JSON.stringify({
      ...params, economy: { ...params.economy, startMoney: 9000, maxMoney: 9000 }, round: { ...params.round, liveSec: 900 },
      weapons: params.weapons.map((weapon, id) => id ? { ...weapon, reserve: 255 } : weapon),
    }),
    map: JSON.stringify({ ...mapData, solids: [...mapData.solids, ...booth], spawns }),
  }
}

export function rangeGame(seed: number, weapon: number) {
  const rules = rangeRules()
  const game = new Game(rules.params, rules.map, seed, 0)
  // An idle opponent in the far corner keeps the round from ending. Nobody ever sees them.
  const ready = game.set_slot(0, layout.team.atk, 1, 0) && game.set_slot(5, layout.team.def, 1, 0) &&
    (weapon < 2 || game.command(0, 1, weapon)) && game.command(0, 2, 0) && game.command(5, 2, 0)
  if (!ready) {
    game.free()
    throw new Error('The range could not be set up')
  }
  game.tick()
  game.take_events()
  return game
}
