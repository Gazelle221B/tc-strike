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
  private yaw = 0
  private pitch = 0
  private selection: number = layout.weaponSelection.none
  private previous: number = layout.weaponSelection.pistol
  private weapon: number = layout.weaponSelection.pistol
  get firing() { return pressed(this.settings.keys.fire, this.keys, this.mouse) }
  get mouseSway() { return this.sway }
  private readonly sway = { x: 0, y: 0 }
  scoped = false

  get locked() { return document.pointerLockElement === this.canvas }

  get aim() {
    return decodeAngles(quantizeYaw(this.yaw), quantizePitch(this.pitch))
  }

  constructor(private readonly canvas: HTMLCanvasElement, private readonly settings: Settings,
    onLock: (locked: boolean) => void, private readonly routeKey: (event: KeyboardEvent) => boolean) {
    const { signal } = this.listeners
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) this.clear()
      onLock(this.locked)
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
      if (this.locked) this.mouse.add(e.button)
    }, { signal })
    document.addEventListener('mouseup', (e) => this.mouse.delete(e.button), { signal })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
    document.addEventListener('keydown', (e) => {
      if (this.routeKey(e) || !this.locked) return
      const keys = settings.keys
      if (e.code === keys.menu) return
      if (e.code === keys.fullscreen && keys.fullscreen === 'F11') return
      if (Object.values(keys).includes(e.code)) e.preventDefault()
      this.keys.add(e.code)
      if (e.repeat) return
      if (e.code === keys.primary) this.selection = layout.weaponSelection.primary
      if (e.code === keys.pistol) this.selection = layout.weaponSelection.pistol
      if (e.code === keys.blade) this.selection = layout.weaponSelection.blade
      if (e.code === keys.previous) this.selection = this.previous
      if (e.code === keys.fullscreen) {
        void (document.fullscreenElement ? document.exitFullscreen() :
          document.documentElement.requestFullscreen()).catch(() => {})
      }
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

  setAim(yaw: number, pitch: number) {
    this.yaw = yaw
    this.pitch = pitch
    this.clear()
  }

  sample(seq: number, viewTick: number, bytes: Uint8Array) {
    encodeInput({
      seq, buttons: buttonMask(this.keys, this.mouse, this.settings.keys),
      yaw: quantizeYaw(this.yaw), pitch: quantizePitch(this.pitch), weaponSel: this.selection, viewTick,
    }, bytes)
    this.selection = layout.weaponSelection.none
  }

  private clear() {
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
