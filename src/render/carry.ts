import { stepCadence } from './locomotion'
import type { Vec3 } from '../game/layout'

/** Inertial offsets for the held model only. The sight, aim ray and world camera never bob. */
export class Carry {
  x = 0
  y = 0
  z = 0
  roll = 0
  private phase = 0
  private weight = 0
  private strafe = 0
  private forward = 0
  private vertical = 0
  private landing = 0
  private grounded = true

  reset() {
    this.x = this.y = this.z = this.roll = this.phase = this.weight = 0
    this.strafe = this.forward = this.vertical = this.landing = 0
    this.grounded = true
  }

  update(velocity: Vec3, yaw: number, grounded: boolean, dtMs: number) {
    const [vx, vy, vz] = velocity
    const speed = Math.hypot(vx, vz)
    const dt = dtMs / 1000
    const ease = 1 - Math.exp(-dt / 0.082)
    const across = vx * Math.cos(yaw) - vz * Math.sin(yaw)
    const along = -vx * Math.sin(yaw) - vz * Math.cos(yaw)
    this.strafe += (Math.max(-1, Math.min(1, across / 4.4)) - this.strafe) * ease
    this.forward += (Math.max(-1, Math.min(1, along / 4.4)) - this.forward) * ease
    this.weight += ((grounded ? Math.min(1, speed / 4.4) : 0) - this.weight) * ease
    if (grounded && speed > 0.12) this.phase = (this.phase + stepCadence(speed) * Math.PI * dt) % (2 * Math.PI)
    // Remember the approach velocity across the landing tick, including an airborne strafe.
    this.landing *= Math.exp(-dt / 0.087)
    if (grounded && !this.grounded) this.landing = Math.max(0, Math.min(1, -this.vertical / 4.8))
    this.grounded = grounded
    this.vertical += ((grounded ? 0 : vy) - this.vertical) * (1 - Math.exp(-dt / 0.048))
    const sway = Math.sin(this.phase) * this.weight
    this.x = 0.006 * sway - 0.011 * this.strafe
    this.y = 0.0048 * Math.sin(2 * this.phase - 0.65) * this.weight
      - 0.0015 * this.vertical - 0.023 * this.landing
    this.z = 0.008 * this.forward - 0.003 * Math.cos(this.phase * 2) * this.weight
    this.roll = 0.012 * sway + 0.034 * this.strafe
  }
}
