import { describe, expect, it, vi } from 'vitest'
import { buttonMask, decodeAngles, encodeInput, Input, lockPointer, mouseAngles, quantizePitch, quantizeYaw } from '../game/input'
import { layout } from '../game/layout'
import { defaultSettings } from '../game/settings'

describe('input conversion', () => {
  it('uses code bindings and maps only gameplay buttons', () => {
    const keys = new Set(['ArrowUp', 'KeyW', 'KeyD', 'Space', defaultSettings.keys.crouch, 'ShiftLeft', 'KeyR', 'KeyE', 'Tab'])
    const bindings = { ...defaultSettings.keys, forward: 'ArrowUp' }
    const b = layout.buttons
    expect(buttonMask(keys, new Set([0, 1, 2]), bindings))
      .toBe(b.forward | b.right | b.jump | b.crouch | b.walk | b.reload | b.use | b.fire | b.scope)
    keys.delete('ArrowUp')
    expect(buttonMask(keys, new Set(), bindings) & b.forward).toBe(0)
    const remapped = { ...bindings, fire: 'KeyV', scope: 'Mouse1' }
    expect(buttonMask(new Set(['KeyV']), new Set([1]), remapped)).toBe(b.fire | b.scope)
    expect(buttonMask(new Set(), new Set([0, 2]), remapped)).toBe(0)
  })

  it('wraps yaw and rounds/clamps signed pitch to the wire range', () => {
    expect(quantizeYaw(0)).toBe(0)
    expect(quantizeYaw(2 * Math.PI)).toBe(0)
    expect(quantizeYaw(-Math.PI / 2)).toBe(49152)
    expect(quantizeYaw(2 * Math.PI - 1e-8)).toBe(0)
    expect(quantizePitch(-Math.PI)).toBe(-32767)
    expect(quantizePitch(Math.PI)).toBe(32767)
    expect(quantizePitch(-0.5 * (89 * Math.PI / 180) / 32767)).toBe(-1)
    expect(decodeAngles(16384, -32767)).toEqual({ yaw: Math.PI / 2, pitch: -89 * Math.PI / 180 })
  })

  it('applies 0.022 degrees per sensitivity unit with scope and inversion', () => {
    const scoped = { ...defaultSettings, scopeSensitivity: 0.5, invertY: true }
    const result = mouseAngles(0, 0, 100, -25, scoped, true)
    expect(result.yaw * 180 / Math.PI).toBeCloseTo(-2.2)
    expect(result.pitch * 180 / Math.PI).toBeCloseTo(-0.55)
    expect(mouseAngles(0, 0, 0, -10000, defaultSettings, false).pitch).toBeCloseTo(89 * Math.PI / 180)
    const rebuilt = decodeAngles(quantizeYaw(result.yaw), quantizePitch(result.pitch))
    expect(quantizeYaw(rebuilt.yaw)).toBe(quantizeYaw(result.yaw))
    expect(quantizePitch(rebuilt.pitch)).toBe(quantizePitch(result.pitch))
  })

  it('writes one exact 16-byte little-endian InputCmd including the reserved byte', () => {
    const packet = new Uint8Array(20).fill(255)
    encodeInput({
      seq: 0xffffffff, buttons: 0x07ff, yaw: 0xffff,
      pitch: -32767, weaponSel: 3, viewTick: 0x12345678,
    }, packet.subarray(4))
    expect([...packet]).toEqual([
      255, 255, 255, 255,
      255, 255, 255, 255, 255, 7, 255, 255, 1, 128, 3, 0, 120, 86, 52, 18,
    ])
  })

  it('keeps a held movement key when resetting the round aim', () => {
    const canvas = new EventTarget() as HTMLCanvasElement
    const document: EventTarget & { pointerLockElement: Element | null } =
      Object.assign(new EventTarget(), { pointerLockElement: canvas })
    vi.stubGlobal('document', document)
    vi.stubGlobal('window', new EventTarget())
    const input = new Input(canvas, defaultSettings, () => {}, () => false)
    try {
      document.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW' }))
      input.setAim(Math.PI, 0, true)
      const bytes = new Uint8Array(layout.input.size)
      const sample = new DataView(bytes.buffer)
      input.sample(1, 0, bytes)
      expect(sample.getUint16(layout.input.buttons, true)).toBe(layout.buttons.forward)
      expect(sample.getUint16(layout.input.yaw, true)).toBe(32768)
      document.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyW' }))
      input.sample(2, 0, bytes)
      expect(sample.getUint16(layout.input.buttons, true)).toBe(0)
    } finally {
      document.pointerLockElement = null
      input.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('preserves short clicks and serializes three device taps across tick boundaries', () => {
    const canvas = new EventTarget() as HTMLCanvasElement
    const doc: EventTarget & { pointerLockElement: Element | null } = Object.assign(new EventTarget(), { pointerLockElement: canvas })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', new EventTarget())
    const input = new Input(canvas, defaultSettings, () => {}, () => false)
    const bytes = new Uint8Array(layout.input.size)
    const sample = () => {
      input.sample(1, 0, bytes)
      return new DataView(bytes.buffer).getUint16(layout.input.buttons, true)
    }
    const b = layout.buttons
    try {
      doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyI' }))
      expect(input.inspecting).toBe(true)
      expect(sample()).toBe(0)
      doc.dispatchEvent(Object.assign(new Event('mousedown'), { button: 0 }))
      doc.dispatchEvent(Object.assign(new Event('mouseup'), { button: 0 }))
      expect(input.inspecting).toBe(false)
      expect(sample()).toBe(b.fire)
      doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyI', repeat: true }))
      expect(input.inspecting).toBe(false)
      doc.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyI' }))
      for (const code of ['KeyC', 'KeyX', 'KeyV', 'KeyR', 'Space']) {
        doc.dispatchEvent(Object.assign(new Event('keydown'), { code }))
        doc.dispatchEvent(Object.assign(new Event('keyup'), { code }))
      }
      for (const button of [0, 2]) {
        doc.dispatchEvent(Object.assign(new Event('mousedown'), { button }))
        doc.dispatchEvent(Object.assign(new Event('mouseup'), { button }))
      }
      expect([sample(), sample(), sample(), sample()]).toEqual([
        b.fire | b.scope | b.reload | b.jump | b.scan, b.anchor, b.veil, 0,
      ])
      doc.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyC' }))
      doc.dispatchEvent(Object.assign(new Event('mousedown'), { button: 0 }))
      doc.pointerLockElement = null
      doc.dispatchEvent(new Event('pointerlockchange'))
      expect(sample()).toBe(0)
    } finally {
      doc.pointerLockElement = null
      input.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('retries pointer lock without unadjusted movement after rejection', async () => {
    const requestPointerLock = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined)
    await lockPointer({ requestPointerLock } as unknown as HTMLCanvasElement)
    expect(requestPointerLock.mock.calls).toEqual([[{ unadjustedMovement: true }], []])
  })
})
