import { layout } from './layout'
import type { Settings } from './settings'

const TAU = 2 * Math.PI
const PITCH_LIMIT = 89 * Math.PI / 180
const ANGLE_STEP = 0.022 * Math.PI / 180

export function quantizeYaw(yaw: number) {
  const wrapped = ((yaw % TAU) + TAU) % TAU
  return Math.round(wrapped * 65536 / TAU) & 0xffff
}

export function quantizePitch(pitch: number) {
  const scaled = Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, pitch)) * 32767 / PITCH_LIMIT
  return Math.sign(scaled) * Math.round(Math.abs(scaled)) || 0
}

export function decodeAngles(yaw: number, pitch: number) {
  return { yaw: yaw * TAU / 65536, pitch: pitch * PITCH_LIMIT / 32767 }
}

export function mouseAngles(yaw: number, pitch: number, dx: number, dy: number, settings: Settings, scoped: boolean) {
  const step = settings.sensitivity * (scoped ? settings.scopeSensitivity : 1) * ANGLE_STEP
  return {
    yaw: (yaw - dx * step) % TAU,
    pitch: Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, pitch + dy * step * (settings.invertY ? 1 : -1))),
  }
}

const movement = ['forward', 'back', 'left', 'right', 'jump', 'crouch', 'walk', 'reload', 'use'] as const
const gear = ['scan', 'veil', 'anchor'] as const

export function buttonMask(keys: ReadonlySet<string>, mouse: ReadonlySet<number>, bindings: Settings['keys']) {
  let mask = 0
  for (const action of movement) {
    if (keys.has(bindings[action])) mask |= layout.buttons[action]
  }
  if (pressed(bindings.fire, keys, mouse)) mask |= layout.buttons.fire
  if (pressed(bindings.scope, keys, mouse)) mask |= layout.buttons.scope
  return mask
}

function pressed(binding: string, keys: ReadonlySet<string>, mouse: ReadonlySet<number>) {
  return binding.startsWith('Mouse') ? mouse.has(Number(binding.slice(5))) : keys.has(binding)
}

interface InputCmd {
  seq: number
  buttons: number
  yaw: number
  pitch: number
  weaponSel: number
  viewTick: number
}

export function encodeInput(cmd: InputCmd, bytes: Uint8Array = new Uint8Array(layout.input.size)): Uint8Array {
  const i = layout.input
  const dv = new DataView(bytes.buffer, bytes.byteOffset, i.size)
  dv.setUint32(i.seq, cmd.seq, true)
  dv.setUint16(i.buttons, cmd.buttons, true)
  dv.setUint16(i.yaw, cmd.yaw, true)
  dv.setInt16(i.pitch, cmd.pitch, true)
  dv.setUint8(i.weaponSel, cmd.weaponSel)
  dv.setUint8(i.reserved, 0)
  dv.setUint32(i.viewTick, cmd.viewTick, true)
  return bytes
}

export async function lockPointer(canvas: HTMLCanvasElement) {
  try {
    await canvas.requestPointerLock({ unadjustedMovement: true })
  } catch {
    await canvas.requestPointerLock()
  }
}

export class Input {
  private readonly keys = new Set<string>()
  private readonly mouse = new Set<number>()
  private readonly listeners = new AbortController()
  // Preserve a short press entirely between worker ticks. Hold-to-use is never repeated.
  private readonly pulses: number[] = []
  private taps = 0
  private yaw = 0
  private pitch = 0
  private selection: number = layout.weaponSelection.none
  private previous: number = layout.weaponSelection.pistol
  private weapon: number = layout.weaponSelection.pistol
  get mouseSway() { return this.sway }
  // Inspection is purely local. Holding it never changes the input packet or the aim.
  get inspecting() {
    const k = this.settings.keys
    return this.keys.has(k.inspect) && !pressed(k.fire, this.keys, this.mouse) && !pressed(k.scope, this.keys, this.mouse)
  }
  private readonly sway = { x: 0, y: 0 }
  scoped = false

  enabled = true
  get locked() { return this.enabled && document.pointerLockElement === this.canvas }

  get aim() {
    return decodeAngles(quantizeYaw(this.yaw), quantizePitch(this.pitch))
  }

  constructor(private readonly canvas: HTMLCanvasElement, private readonly settings: Settings,
    onLock: (locked: boolean) => void, private readonly routeKey: (event: KeyboardEvent) => boolean) {
    const { signal } = this.listeners
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) this.clear()
      if (this.enabled) onLock(this.locked)
    }, { signal })
    window.addEventListener('blur', () => this.clear(), { signal })
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return
      const next = mouseAngles(this.yaw, this.pitch, e.movementX, e.movementY, settings, this.scoped)
      this.yaw = next.yaw
      this.pitch = next.pitch
      this.sway.x += e.movementX
      this.sway.y += e.movementY
    }, { signal })
    document.addEventListener('mousedown', (e) => {
      if (!this.locked) return
      this.mouse.add(e.button)
      if ([settings.keys.fire, settings.keys.scope].includes('Mouse' + e.button)) this.keys.delete(settings.keys.inspect)
      if (settings.keys.fire === 'Mouse' + e.button) this.taps |= layout.buttons.fire
      if (settings.keys.scope === 'Mouse' + e.button) this.taps |= layout.buttons.scope
    }, { signal })
    document.addEventListener('mouseup', (e) => this.mouse.delete(e.button), { signal })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
    document.addEventListener('keydown', (e) => {
      const keys = settings.keys
      if (!this.enabled || e.code === keys.fullscreen || this.routeKey(e) || !this.locked) return
      if (e.code === keys.menu) return
      if (Object.values(keys).includes(e.code)) e.preventDefault()
      if (e.repeat) return
      this.keys.add(e.code)
      if (e.code === keys.fire || e.code === keys.scope || e.code === keys.use || e.code === keys.reload ||
        e.code === keys.primary || e.code === keys.pistol || e.code === keys.blade || e.code === keys.previous ||
        e.code === keys.scan || e.code === keys.veil || e.code === keys.anchor) this.keys.delete(keys.inspect)
      for (const action of gear) {
        const bit = layout.buttons[action]
        if (e.code === keys[action] && !this.pulses.includes(bit)) this.pulses.push(bit)
      }
      for (const action of ['fire', 'scope', 'reload', 'jump'] as const) {
        if (e.code === keys[action]) this.taps |= layout.buttons[action]
      }
      if (e.code === keys.primary) this.selection = layout.weaponSelection.primary
      if (e.code === keys.pistol) this.selection = layout.weaponSelection.pistol
      if (e.code === keys.blade) this.selection = layout.weaponSelection.blade
      if (e.code === keys.previous) this.selection = this.previous
    }, { signal })
    document.addEventListener('keyup', (e) => this.keys.delete(e.code), { signal })
  }

  setWeapon(id: number) {
    const next = id === 0 ? layout.weaponSelection.blade :
      id === 1 ? layout.weaponSelection.pistol : layout.weaponSelection.primary
    if (next !== this.weapon) {
      this.previous = this.weapon
      this.weapon = next
    }
  }

  setAim(yaw: number, pitch: number, keepButtons = false) {
    if (!keepButtons) this.clear()
    this.yaw = yaw
    this.pitch = pitch
    this.sway.x = this.sway.y = 0
  }

  sample(seq: number, viewTick: number, bytes: Uint8Array) {
    encodeInput({
      seq, buttons: buttonMask(this.keys, this.mouse, this.settings.keys) | this.taps | (this.pulses.shift() ?? 0),
      yaw: quantizeYaw(this.yaw), pitch: quantizePitch(this.pitch), weaponSel: this.selection, viewTick,
    }, bytes)
    this.taps = 0
    this.selection = layout.weaponSelection.none
  }

  private clear() {
    this.pulses.length = this.taps = 0
    this.keys.clear()
    this.mouse.clear()
    this.selection = layout.weaponSelection.none
    this.sway.x = this.sway.y = 0
  }

  dispose() {
    this.listeners.abort()
    if (this.locked) document.exitPointerLock()
  }
}
