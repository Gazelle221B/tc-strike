import { layout } from '../game/layout'
import { LocalSim } from '../game/sim'

export const botSlots = 6

function setRoster(sim: LocalSim) {
  const g = sim.game
  if (!g.set_online()) throw new Error('Cannot initialize the observer match')
  for (let i = 0; i < botSlots; i++) {
    if (!g.set_slot(i, i < 3 ? layout.team.atk : layout.team.def, 2, 1)) throw new Error('Cannot assign actor')
  }
}

export async function botMatch(seed: number) {
  const sim = await LocalSim.create(seed >>> 0)
  try {
    setRoster(sim)
    return sim
  } catch (error) {
    sim.game.free()
    throw error
  }
}
