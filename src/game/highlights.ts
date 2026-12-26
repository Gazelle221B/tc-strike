import { layout } from './layout'
import type { GameEvent, GameView } from './layout'

/** Count confirmed enemies once per life. A spectator never inherits someone else's streak. */
export class Eliminations {
  private round = -1
  private epoch = -1
  private victims = Array<number>(layout.maxSlots).fill(0)

  clear() {
    this.round = -1
    this.victims.fill(0)
  }

  update(view: GameView, events: readonly GameEvent[]) {
    const { roundNo, epoch, phase } = view.header
    if (this.round !== roundNo || this.epoch !== epoch || phase === layout.phase.buy) {
      this.clear()
      this.round = roundNo
      this.epoch = epoch
    }
    if (phase === layout.phase.buy) return 0
    for (const e of events) {
      if (e.kind !== layout.eventKind.kill) continue
      const killer = view.players.find(p => p.slot === e.slotA)
      const victim = view.players.find(p => p.slot === e.slotB)
      if (killer && victim && (killer.flags ^ victim.flags) & layout.playerFlags.def) this.victims[e.slotA] |= 1 << e.slotB
    }
    return this.count(view.header.localSlot)
  }

  count(slot: number) {
    let n = this.victims[slot], count = 0
    while (n) { n &= n - 1; count++ }
    return count
  }
}
