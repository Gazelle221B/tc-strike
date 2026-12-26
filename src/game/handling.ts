/** Presentation beats on the firing clock, in ms. The simulation owns the next legal shot. */
export const bolt = {
  reach: 95, sound: 245, grip: 265, lift: 392, eject: 550, back: 574,
  feed: 666, forward: 843, lock: 984, release: 1150, ready: 1240,
} as const

/** Fractions of the actual reload. An empty gun needs time to chamber the first round. */
export const magazine = { out: 0.14, in: 0.70, dryIn: 0.55, catch: 0.69, pull: 0.79, closed: 0.855, grip: 0.975 } as const

/** Finish the right-hand stroke before the support hand leaves the fore-end on an immediate reload. */
export function reloadDelay(id: number, empty: boolean, shotAgeMs: number) {
  if (id !== 4) return 0
  return Math.max(0, (empty ? 800 : 1080) - shotAgeMs)
}

export function ramp(value: number, start: number, end: number) {
  const p = Math.min(1, Math.max(0, (value - start) / (end - start)))
  return p * p * (3 - 2 * p)
}

export function rackPull(t: number) {
  return ramp(t, magazine.catch, magazine.pull) - ramp(t, magazine.pull, magazine.closed)
}

/** Empty Longbows remain open after extraction until the fresh magazine seats. */
export function boltCycle(age: number, empty: boolean, reload: number) {
  const b = bolt, m = magazine
  const up = ramp(age, b.grip, b.lift)
  const pull = ramp(age, b.lift, b.back)
  const feed = empty ? ramp(reload, m.catch, m.pull) : ramp(age, b.feed, b.forward)
  const lock = empty ? ramp(reload, m.pull, m.closed) : ramp(age, b.forward, b.lock)
  const hold = ramp(age, b.reach, b.grip) - (empty ? ramp(age, b.back + 40, 820) : ramp(age, b.lock, b.release))
  const returnHand = empty ? ramp(reload, m.dryIn, m.catch) - ramp(reload, m.closed, m.grip) : 0
  const roll = ramp(age, 45, b.grip) - (empty ? ramp(age, b.back + 55, 880) : ramp(age, b.lock, b.ready))
  return {
    lift: 1.01 * up * (1 - lock),
    open: pull * (1 - feed),
    hand: Math.max(hold, returnHand),
    roll: Math.max(roll, empty ? ramp(reload, m.dryIn, m.catch) - ramp(reload, m.closed, 1) : 0),
  }
}
