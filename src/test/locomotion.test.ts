import { Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { Footwork, stepCadence } from '../render/locomotion'

describe('world-space foot contacts', () => {
  it.each([[0, -3.4], [0, 2.8], [3.4, 0], [-3.4, 0], [2.4, -2.4], [-2.4, 2.4]])(
    'keeps supporting feet still while moving at (%s, %s)', (vx, vz) => {
      const rig = new Footwork(), point = new Vector3()
      const position = [0, 0, 0]
      rig.update(position, 0, 0, true, 0)
      let planted = 0, lifted = 0, maxReach = 0, maxCross = 0
      for (let frame = 1; frame <= 180; frame++) {
        position[0] += vx / 60
        position[2] += vz / 60
        const before = rig.feet.map(f => ({ p: f.point.clone(), planted: f.planted }))
        rig.update(position, 0, frame * 1000 / 60, true, 0)
        if (Math.abs(vx) > Math.abs(vz)) expect(rig.feet[1].point.x - rig.feet[0].point.x).toBeGreaterThan(0.13)
        rig.feet.forEach((f, i) => {
          if (before[i].planted && f.planted) {
            expect(f.point.distanceTo(before[i].p)).toBe(0)
            planted++
          }
          if (f.lift > 0.03) lifted++
          rig.local(i, position, 0, point)
          maxReach = Math.max(maxReach, Math.hypot(point.x, point.z))
          maxCross = Math.max(maxCross, -f.side * point.x)
          expect(point.toArray().every(Number.isFinite)).toBe(true)
        })
      }
      // Running has a flight phase. At 27–32% stance duty this is 80–110 contact frames,
      // with every supporting frame above still required to remain at exactly the same point.
      expect(planted).toBeGreaterThan(75)
      expect(lifted).toBeGreaterThan(80)
      expect(maxReach).toBeLessThan(820)
      expect(maxCross).toBeLessThan(380)
    })

  it('finishes the lifted step after stopping and keeps a settled stance', () => {
    const rig = new Footwork(), position = [0, 0, 0]
    rig.update(position, 0, 0, true, 0)
    for (let f = 1; f < 45; f++) {
      position[2] -= 0.04
      rig.update(position, 0, f * 1000 / 60, true, 0)
    }
    for (let f = 45; f < 125; f++) rig.update(position, 0, f * 1000 / 60, true, 0)
    expect(rig.feet.every(f => f.planted && f.lift === 0)).toBe(true)
    const feet = rig.feet.map(f => f.point.clone())
    for (let f = 125; f < 150; f++) rig.update(position, 0, f * 1000 / 60, true, 0)
    rig.feet.forEach((f, i) => expect(f.point.distanceTo(feet[i])).toBe(0))
    expect(rig.weight).toBeLessThan(0.001)
  })

  it('keeps planted contact through a turn, then steps into the new stance', () => {
    const rig = new Footwork()
    rig.update([2, 0, 3], 0, 0, true, 0)
    let contacts = 0
    for (let f = 1; f <= 90; f++) {
      const before = rig.feet.map(foot => ({ p: foot.point.clone(), planted: foot.planted }))
      rig.update([2, 0, 3], Math.min(1, f / 40) * Math.PI / 2, f * 1000 / 60, true, 0)
      rig.feet.forEach((foot, i) => {
        if (before[i].planted && foot.planted) { expect(foot.point.distanceTo(before[i].p)).toBe(0); contacts++ }
      })
    }
    expect(contacts).toBeGreaterThan(75)
    expect(rig.feet.every(f => f.planted)).toBe(true)
  })

  it('resets on replay seeks and teleporting without carrying old velocity', () => {
    const rig = new Footwork(), point = new Vector3()
    rig.update([0, 0, 0], 0, 100, true, 0)
    rig.update([0, 0, -0.08], 0, 116, true, 0)
    rig.update([20, 0, 10], 1.2, 132, true, 0)
    expect(rig.velocity.length()).toBe(0)
    for (let i = 0; i < 2; i++) expect(rig.local(i, [20, 0, 10], 1.2, point).length()).toBeLessThan(250)
    rig.update([0, 0, 0], 0, 0, true, 0)
    expect(rig.feet.every(f => f.planted && f.lift === 0)).toBe(true)
  })

  it('absorbs the first landing once and lets the compression recover', () => {
    const rig = new Footwork()
    rig.update([0, 0, 0], 0, 0, true, 0)
    for (let i = 1; i <= 24; i++) rig.update([0, 0.4, -0.01 * i], 0, i * 1000 / 60, false, 0)
    rig.update([0, 0, -0.25], 0, 25 * 1000 / 60, true, 0)
    expect(rig.landing).toBeGreaterThan(0.8)
    for (let i = 26; i <= 80; i++) rig.update([0, 0, -0.25], 0, i * 1000 / 60, true, 0)
    expect(rig.landing).toBeLessThan(0.001)
  })

  it('sets fresh contacts after landing far from the takeoff point', () => {
    const rig = new Footwork(), point = new Vector3()
    rig.update([0, 0, 0], 0, 0, true, 0)
    for (let f = 1; f <= 40; f++) rig.update([f * 0.07, 0.5, 0], 0, f * 1000 / 60, false, 0)
    rig.update([2.87, 0, 0], 0, 41 * 1000 / 60, true, 0)
    for (let i = 0; i < 2; i++) expect(rig.local(i, [2.87, 0, 0], 0, point).length()).toBeLessThan(220)
  })

  for (const fps of [30, 60, 144]) for (const hz of new Set([16, 30, fps])) for (const speed of [1.6, 3.4, 4]) for (const lateral of [false, true]) {
    it(`keeps a human cadence at ${speed} m/s, ${fps} fps with ${hz} Hz positions, ${lateral ? 'sideways' : 'forward'}`, () => {
      const rig = new Footwork(), local = new Vector3()
      rig.update([0, 0, 0], 0, 0, true, 0)
      let hits = 0, reach = 0, flight = 0, samples = 0, velocity = 0
      for (let frame = 1; frame <= fps * 8; frame++) {
        const time = frame / fps
        const distance = speed * Math.floor(time * hz + 1e-6) / hz
        const position = lateral ? [distance, 0, 0] : [0, 0, -distance]
        const before = rig.feet.map(f => ({ p: f.point.clone(), planted: f.planted }))
        rig.update(position, 0, time * 1000, true, 0)
        rig.feet.forEach((f, i) => {
          if (before[i].planted && f.planted) expect(f.point.distanceTo(before[i].p)).toBe(0)
          if (time > 1 && !before[i].planted && f.planted) hits++
          if (time > 1) reach = Math.max(reach, rig.local(i, position, 0, local).length())
        })
        if (lateral) expect(rig.feet[1].point.x - rig.feet[0].point.x).toBeGreaterThan(0.13)
        if (time > 1) {
          if (rig.feet.every(f => !f.planted)) flight++
          samples++; velocity += rig.speed
        }
      }
      const rate = hits / 7
      expect(rate).toBeGreaterThan(speed < 2 ? 2.3 : 3.5)
      expect(rate).toBeLessThan(speed < 2 ? 3.6 : 5.05)
      expect(velocity / samples).toBeCloseTo(speed, 1)
      expect(reach).toBeLessThan(850)
      if (speed > 3) expect(flight / samples).toBeGreaterThan(0.08)
    })
  }

  it('pivots both lifted feet through a quick half turn without moving a planted sole', () => {
    const rig = new Footwork(), local = new Vector3()
    rig.update([0, 0, 0], 0, 0, true, 0)
    for (let frame = 1; frame <= 80; frame++) {
      const yaw = frame < 10 ? 0 : Math.PI
      const before = rig.feet.map(f => ({ p: f.point.clone(), planted: f.planted }))
      rig.update([0, 0, 0], yaw, frame * 1000 / 60, true, 0)
      rig.feet.forEach((f, i) => {
        if (before[i].planted && f.planted) expect(f.point.distanceTo(before[i].p)).toBe(0)
        expect(rig.local(i, [0, 0, 0], yaw, local).length()).toBeLessThan(250)
      })
      expect(rig.feet[0].point.distanceTo(rig.feet[1].point)).toBeGreaterThan(0.15)
    }
    expect(rig.feet.every(f => f.planted)).toBe(true)
    expect(rig.local(0, [0, 0, 0], Math.PI, local).x).toBeLessThan(-100)
    expect(rig.local(1, [0, 0, 0], Math.PI, local).x).toBeGreaterThan(100)
  })

  it('retargets a running reversal and settles within 700 ms after an abrupt stop', () => {
    const rig = new Footwork(), local = new Vector3(), position = [0, 0, 0]
    rig.update(position, 0, 0, true, 0)
    for (let frame = 1; frame <= 280; frame++) {
      const yaw = frame < 120 ? 0 : Math.PI
      if (frame < 120) position[2] -= 3.4 / 60
      else if (frame < 240) position[2] += 3.4 / 60
      const before = rig.feet.map(f => ({ p: f.point.clone(), planted: f.planted }))
      rig.update(position, yaw, frame * 1000 / 60, true, 0)
      rig.feet.forEach((f, i) => {
        if (before[i].planted && f.planted) expect(f.point.distanceTo(before[i].p)).toBe(0)
        expect(rig.local(i, position, yaw, local).length()).toBeLessThan(850)
      })
    }
    expect(rig.feet.every(f => f.planted && f.lift === 0)).toBe(true)
    expect(rig.cadence).toBe(0)
    expect(stepCadence(1.6)).toBeCloseTo(2.748)
    expect(stepCadence(3.4)).toBeCloseTo(4.152)
    expect(stepCadence(4)).toBeCloseTo(4.62)
  })
})
