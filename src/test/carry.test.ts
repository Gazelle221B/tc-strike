import { describe, expect, it } from 'vitest'
import { Carry } from '../render/carry'

describe('first-person carry', () => {
  it('keeps gait speed and inertial offsets independent of display rate', () => {
    const offsets = [30, 60, 144].map(fps => {
      const carry = new Carry()
      for (let frame = 0; frame < fps * 3; frame++) carry.update([2.4, 0, -2.4], 0, true, 1000 / fps)
      return [carry.x, carry.y, carry.z, carry.roll]
    })
    expect(Math.abs(offsets[0][0])).toBeGreaterThan(0.001)
    for (const frame of offsets) frame.forEach((n, i) => expect(n).toBeCloseTo(offsets[0][i], 9))
  })
  it('leans against sideways travel, follows the camera heading and eases to a stop', () => {
    const carry = new Carry()
    for (let n = 0; n < 60; n++) carry.update([4, 0, 0], 0, true, 16)
    expect(carry.x).toBeLessThan(0)
    expect(carry.roll).toBeGreaterThan(0)
    for (let n = 0; n < 60; n++) carry.update([4, 0, 0], Math.PI, true, 16)
    expect(carry.x).toBeGreaterThan(0)
    expect(carry.roll).toBeLessThan(0)
    for (let n = 0; n < 60; n++) carry.update([0, 0, 0], Math.PI, true, 16)
    for (const offset of [carry.x, carry.y, carry.z, carry.roll]) expect(offset).toBeCloseTo(0, 5)
  })
  it('absorbs a hard landing once, settles and clears all movement for reduced motion', () => {
    const carry = new Carry()
    for (let n = 0; n < 15; n++) carry.update([0, -5, 0], 0, false, 16)
    expect(carry.y).toBeGreaterThan(0)
    carry.update([0, 0, 0], 0, true, 16)
    expect(carry.y).toBeLessThan(-0.012)
    for (let n = 0; n < 40; n++) carry.update([0, 0, 0], 0, true, 16)
    expect(Math.abs(carry.y)).toBeLessThan(0.0001)
    carry.update([3, 3, -2], 0, false, 16)
    carry.reset()
    expect([carry.x, carry.y, carry.z, carry.roll]).toEqual([0, 0, 0, 0])
  })
})
