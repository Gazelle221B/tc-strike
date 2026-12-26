import { Vector3 } from 'three/webgpu'

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const ease = (n: number) => n * n * (3 - 2 * n)
const angle = (n: number) => Math.atan2(Math.sin(n), Math.cos(n))

/** Footfalls per second while moving. Callers fade the motion to zero at rest. */
export const stepCadence = (speed: number) => clamp(1.5 + Math.max(0, speed) * 0.78, 1.7, 5.3)

/** The two contacts have independent stance and swing times, including the flight phase of a run. */
export class Footwork {
  readonly feet = [-1, 1].map(side => ({ side, point: new Vector3(), from: new Vector3(), to: new Vector3(),
    lift: 0, swing: 1, yaw: 0, fromYaw: 0, toYaw: 0, planted: true,
    pivot: false, start: 0, land: Infinity, leave: Infinity, stance: 0.4 }))
  readonly velocity = new Vector3()
  speed = 0
  forward = 0
  strafe = 0
  weight = 0
  landing = 0
  phase = 0
  cadence = 0
  private readonly last = new Vector3()
  private readonly observed = new Vector3()
  private readonly sample = new Vector3()
  private readonly target = new Vector3()
  private readonly pivotCentre = new Vector3()
  private now = -Infinity
  private readonly samples = Array.from({ length: 32 }, () => ({ at: -Infinity, x: 0, z: 0 }))
  private sampleIndex = 0
  private sampleAt = 0
  private sampleGap = 1 / 60
  private lastYaw = 0
  private active = false
  private grounded = true
  private airborne = 0
  private pivotAt = -Infinity
  private pivotAngle = 0

  reset() { this.now = -Infinity }

  update(position: readonly number[], yaw: number, now: number, grounded: boolean, crouch: number, showcase = false) {
    const time = now / 1000, dt = time - this.now
    const distance = Math.hypot(position[0] - this.last.x, position[2] - this.last.z)
    const reset = !Number.isFinite(dt) || dt <= 0 || dt > 0.3 || distance > 1.2 || showcase
    const cos = Math.cos(yaw), sin = Math.sin(yaw), width = 0.145 + crouch * 0.021
    const home = (side: number, lead = 0) => this.target.set(position[0] + side * width * cos + lead * this.velocity.x,
      position[1] + 0.081, position[2] - side * width * sin + lead * this.velocity.z)
    if (reset) {
      this.velocity.set(0, 0, 0)
      this.observed.set(0, 0, 0)
      this.sample.set(position[0], position[1], position[2])
      this.samples.forEach(s => { s.at = -Infinity })
      Object.assign(this.samples[0], { at: time, x: position[0], z: position[2] })
      this.sampleIndex = 1
      this.sampleAt = time
      this.sampleGap = 1 / 60
      this.speed = this.weight = this.landing = this.phase = this.airborne = this.cadence = 0
      this.forward = this.strafe = 0
      this.active = false
      this.pivotAt = -Infinity
      for (const f of this.feet) {
        f.point.copy(home(f.side))
        f.point.z += f.side * 0.04 * cos
        f.point.x += f.side * 0.04 * sin
        f.yaw = yaw - f.side * 0.07
        f.lift = 0
        f.planted = true
        f.swing = 1
        f.land = f.leave = Infinity
      }
    } else {
      // Estimate between distinct position samples, not the last render frame. Held 16 Hz snapshots
      // otherwise look like a sequence of 20 m/s impulses separated by zero-speed frames.
      if (distance > 0.000001) {
        const gap = Math.max(0.004, time - this.sampleAt)
        const instantX = (position[0] - this.sample.x) / gap, instantZ = (position[2] - this.sample.z) / gap
        const reversed = instantX * this.observed.x + instantZ * this.observed.z < -0.05
        if (reversed) {
          this.samples.forEach(s => { s.at = -Infinity })
          Object.assign(this.samples[0], { at: this.sampleAt, x: this.sample.x, z: this.sample.z })
          this.sampleIndex = 1
        }
        let oldest = this.samples[0], baseline = oldest
        let before = -Infinity
        for (const s of this.samples) {
          if (!Number.isFinite(s.at)) continue
          if (!Number.isFinite(oldest.at) || s.at < oldest.at) oldest = s
          if (s.at <= time - 0.15 && s.at > before) { baseline = s; before = s.at }
        }
        if (!Number.isFinite(before)) baseline = oldest
        const span = Math.max(0.004, time - baseline.at)
        this.observed.set((position[0] - baseline.x) / span, 0, (position[2] - baseline.z) / span)
        Object.assign(this.samples[this.sampleIndex++ % this.samples.length], { at: time, x: position[0], z: position[2] })
        if (this.observed.length() > 6.5) this.observed.setLength(6.5)
        this.sampleGap += (clamp(gap, 1 / 144, 0.12) - this.sampleGap) * 0.45
        this.sample.set(position[0], position[1], position[2])
        this.sampleAt = time
      }
      const quiet = time - this.sampleAt > Math.max(0.065, this.sampleGap * 1.6)
      const response = 1 - Math.exp(-dt / (quiet ? 0.055 : 0.075))
      this.velocity.lerp(quiet ? this.target.set(0, 0, 0) : this.observed, response)
      this.speed = this.velocity.length()
      this.forward = -(this.velocity.x * sin + this.velocity.z * cos) / Math.max(0.01, this.speed)
      this.strafe = (this.velocity.x * cos - this.velocity.z * sin) / Math.max(0.01, this.speed)
      this.weight += (clamp(this.speed / 3.6, 0, 1) - this.weight) * (1 - Math.exp(-dt / 0.1))
      this.landing *= Math.exp(-dt / 0.115)
      const justLanded = grounded && !this.grounded
      if (justLanded) {
        this.landing = Math.min(1, 0.25 + this.airborne * 1.6)
        this.active = false
        for (const f of this.feet) {
          f.point.copy(home(f.side)); f.land = f.leave = Infinity; f.swing = 1; f.lift = 0; f.planted = true
        }
      }
      this.airborne = grounded ? 0 : this.airborne + dt
      const moving = grounded && !quiet && this.speed > 0.16
      const forecastSpeed = Math.max(this.speed, quiet ? 0 : this.observed.length())
      const cadence = stepCadence(forecastSpeed)
      const period = 2 / cadence
      const run = clamp((forecastSpeed - 1.8) / 1.3, 0, 1)
      const duty = 0.62 - 0.30 * run - Math.abs(this.strafe) * (0.18 - 0.13 * run)
      const stance = period * duty
      this.cadence = moving ? cadence : 0
      const begin = (index: number, land: number) => {
        const f = this.feet[index]
        f.pivot = false
        f.start = time
        f.land = land
        f.stance = stance
        f.from.copy(f.point)
        f.fromYaw = f.yaw
        f.toYaw = f.yaw + angle(yaw - f.yaw) - f.side * 0.07
        f.to.copy(home(f.side, moving ? Math.max(0, land - time) + stance * 0.5 : 0))
        f.swing = 0
        f.planted = false
      }
      if (moving && !this.active && !justLanded) {
        this.active = true
        const lead = Math.abs(this.strafe) > 0.45 && this.strafe > 0 ? 1 : 0
        begin(lead, time + period * 0.5)
        const support = this.feet[1 - lead]
        support.stance = stance
        support.leave = time + stance
        support.land = time + period
      }
      if (this.active && !moving && quiet) {
        this.active = false
        for (const f of this.feet) if (f.planted) f.land = f.leave = Infinity
      }
      const turn = angle(yaw - this.lastYaw)
      if (grounded && Math.abs(turn) > 0.65) {
        this.pivotAt = time
        this.pivotAngle = turn
        this.pivotCentre.set(position[0], position[1], position[2])
        for (let i = 0; i < 2; i++) { begin(i, time + 0.22); this.feet[i].pivot = true }
      }
      const pivot = time - this.pivotAt < 0.22
      for (let i = 0; i < 2; i++) {
        const f = this.feet[i]
        if (f.planted && this.active && time >= f.leave) begin(i, f.land)
        if (f.planted && !this.active && !moving && grounded) {
          home(f.side)
          if (Math.hypot(f.point.x - this.target.x, f.point.z - this.target.z) > 0.095 || Math.abs(angle(f.yaw - yaw)) > 0.29) {
            if (this.feet[1 - i].planted) begin(i, time + 0.20)
          }
        }
        if (f.planted) continue
        f.swing = clamp((time - f.start) / Math.max(0.08, f.land - f.start), 0, 1)
        const a = ease(f.swing)
        if (pivot) {
          const dx = f.from.x - this.pivotCentre.x, dz = f.from.z - this.pivotCentre.z
          const turn = this.pivotAngle * a, c = Math.cos(turn), s = Math.sin(turn)
          f.point.set(position[0] + dx * c + dz * s, position[1] + 0.081, position[2] - dx * s + dz * c)
          home(f.side, moving ? Math.max(0, f.land - time) + f.stance * 0.5 : 0)
          f.to.lerp(this.target, 1 - Math.exp(-dt / 0.035))
          f.point.lerp(f.to, a * a)
        } else {
          home(f.side, moving ? Math.max(0, f.land - time) + f.stance * 0.5 : 0)
          f.to.lerp(this.target, 1 - Math.exp(-dt / 0.035))
          f.point.lerpVectors(f.from, f.to, a)
        }
        f.lift = Math.sin(Math.PI * f.swing) * (0.055 + Math.min(0.045, this.speed * 0.012))
        f.yaw = f.fromYaw + (f.toYaw - f.fromYaw) * a
        // A late or held snapshot may move the hips across the last forecast. Retarget only
        // the airborne foot into reach; a planted sole keeps its exact world contact.
        const dx = f.point.x - position[0], dz = f.point.z - position[2]
        const reach = Math.hypot(dx, dz)
        if (reach > 0.57) {
          f.point.x = position[0] + dx * 0.57 / reach
          f.point.z = position[2] + dz * 0.57 / reach
        }
      }
      // Lateral running uses a shuffle. Enforce the gap only in the airborne feet so neither
      // supporting sole moves, and skip a pivot where the pair intentionally turns as one.
      if (!pivot && Math.abs(this.strafe) > 0.55) {
        const [left, right] = this.feet
        const across = (right.point.x - left.point.x) * cos - (right.point.z - left.point.z) * sin
        const correction = Math.max(0, 0.145 - across)
        if (!left.planted && !right.planted) {
          left.point.x -= correction * cos * 0.5; left.point.z += correction * sin * 0.5
          right.point.x += correction * cos * 0.5; right.point.z -= correction * sin * 0.5
        } else if (!left.planted) {
          left.point.x -= correction * cos; left.point.z += correction * sin
        } else if (!right.planted) {
          right.point.x += correction * cos; right.point.z -= correction * sin
        }
      }
      for (const f of this.feet) if (!f.planted && f.swing >= 1) {
        f.planted = true
        f.lift = 0
        if (this.active) {
          f.stance = stance
          const firstAfterPivot = f.pivot && f.side < 0
          f.leave = f.land + stance * (firstAfterPivot ? 0.5 : 1)
          f.land += period * (firstAfterPivot ? 0.5 : 1)
        } else f.land = f.leave = Infinity
        f.pivot = false
      }
      if (this.active) this.phase += dt * cadence * Math.PI
    }
    this.last.set(position[0], position[1], position[2])
    if (grounded) for (const f of this.feet) f.point.y = position[1] + 0.081
    this.now = time
    this.lastYaw = yaw
    this.grounded = grounded
  }

  /** Convert the planted ankle into the operator's millimetre rig coordinates. */
  local(index: number, position: readonly number[], yaw: number, out: Vector3) {
    const f = this.feet[index], dx = f.point.x - position[0], dz = f.point.z - position[2]
    return out.set((dx * Math.cos(yaw) - dz * Math.sin(yaw)) * 1000,
      (f.point.y - position[1] + f.lift) * 1000, (dx * Math.sin(yaw) + dz * Math.cos(yaw)) * 1000)
  }
}
