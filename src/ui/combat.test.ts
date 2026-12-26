import { expect, it } from 'vitest'
import { layout } from '../game/layout'
import type { GameView, Vec3 } from '../game/layout'
import { mapData, params } from '../game/sim'
import { ARMOR, callout, objective, perspective, recommendation, roundResult, rules, sideSwapped, weaponStats } from './combatInfo'

const { phase, bombState, playerFlags: flags, none } = layout
const name = (slot: number) => 'P' + slot

function game(def: boolean, header: Partial<GameView['header']> = {}, position: Vec3 = [0, 0, 21]) {
  return {
    header: { localSlot: 0, phase: phase.live, bombState: bombState.carried, bombSlot: 1, bombPosition: [0, 0, 0],
      plantProgress: 0, defuseProgress: 0, winner: 0, reason: 0, roundNo: 1, scoreAtk: 4, scoreDef: 2, ...header },
    players: Array.from({ length: 6 }, (_, slot) => ({ slot, hp: 100, position,
      flags: flags.alive | ((slot < 3) === def ? flags.def : 0) })),
    local: { position }, view: { interact: 0, spectateSlot: none },
  } as unknown as GameView
}

it('keeps the local team as "mine" on either side', () => {
  expect(perspective(game(false))).toMatchObject({ def: false, allyScore: 4, enemyScore: 2 })
  expect(perspective(game(true))).toMatchObject({ def: true, allyScore: 2, enemyScore: 4 })
  expect(perspective(game(true)).allies.map((p) => p.slot)).toEqual([0, 1, 2])
})

it('names sites from their bounds', () => {
  for (const { id, bounds: [west, east, north, south] } of mapData.sites) {
    expect(callout([(west + east) / 2, 0, (north + south) / 2])).toBe(id + ' Site')
  }
})

it('gives role-specific objectives without leaking to the other side', () => {
  expect(objective(game(false), name).text).toBe('Escort P1 with the bomb')
  expect(objective(game(false, { bombSlot: 0 }), name).tone).toBe('self')
  expect(objective(game(true), name).text).not.toContain('P1')
  const planted = { phase: phase.bombPlanted, bombState: bombState.planted, bombSlot: none, defuseProgress: 50 }
  expect(objective(game(false, planted), name).text).not.toMatch(/defus/i)
  expect(objective(game(true, planted), name).text).toContain('Ally defusing')
})

it('explains the round from the local side', () => {
  const end = { phase: phase.roundEnd, winner: layout.winner.def, reason: layout.reason.time }
  expect(roundResult(game(true, end))).toEqual({ won: true, text: 'Sites held until time ran out' })
  expect(roundResult(game(false, end))).toEqual({ won: false, text: 'Time ran out before the plant' })
  expect(roundResult(game(false))).toBeUndefined()
  expect(sideSwapped(game(true, { phase: phase.buy, roundNo: rules.round.sideSwapAfter + 1 }))).toBe(true)
  expect(sideSwapped(game(true, { phase: phase.buy, roundNo: rules.round.sideSwapAfter }))).toBe(false)
})

it('describes purchases with the simulation rules', () => {
  const { armorPrice } = params.economy
  const rifle = params.weapons[3].price
  expect(recommendation(armorPrice, 0)).toEqual([ARMOR])
  expect(recommendation(rifle + armorPrice, 0)).toEqual([3, ARMOR])
  expect(recommendation(rifle + armorPrice, 100)).toEqual([3])
  expect(recommendation(0, 0)).toEqual([])
  expect(weaponStats(3, 3).every((stat) => stat.delta === 0 && stat.better === 0)).toBe(true)
  const [shots] = weaponStats(4, 1)
  expect(shots.delta).toBeLessThan(0)
  expect(shots.better).toBe(1)
})
