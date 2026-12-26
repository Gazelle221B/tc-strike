import { expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { layout } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { defaultSettings } from '../game/settings'
import { GameRenderer } from '../render/renderer'

it('consumes delayed automatic shot confirmations individually without replaying kicks', () => {
  const shot = vi.fn()
  const update = vi.fn()
  const renderer: GameRenderer = Object.assign(Object.create(GameRenderer.prototype), {
    camera: new PerspectiveCamera(),
    viewCamera: new PerspectiveCamera(54),
    barrel: new Vector3(),
    actors: { update: vi.fn() },
    shutters: { update: vi.fn() },
    effects: { shot, update: vi.fn() },
    model: { update, muzzle: () => new Vector3(0.16, -0.07, -0.85) },
    renderer: { shadowMap: {}, render: vi.fn(), clearDepth: vi.fn() },
    resize: vi.fn(),
    settings: defaultSettings,
    pendingShots: [],
    shotAt: -Infinity,
    damageAt: -Infinity,
    blastAt: -Infinity,
    beepAt: -Infinity,
  })
  const view = {
    header: { localSlot: 0, phase: layout.phase.live },
    players: [{ slot: 0, hp: 100, weaponId: 3, flags: 0, position: [0, 0, 0] }],
    view: { spectateSlot: layout.none, recoilPitch: 0, recoilYaw: 0, eyeHeight: 1.6 },
  } as GameView
  const aim = { yaw: 0, pitch: 0, swayX: 0, swayY: 0 }
  const draw = (now: number, events: GameEvent[], predictions: number[] = []) =>
    renderer.draw(view, aim, events, [], now, () => true, new Float32Array(predictions))
  const confirmed = (tickLo: number, position: Vec3): GameEvent => ({
    kind: layout.eventKind.shot, slotA: 0, slotB: layout.none, arg: 3, position, tickLo,
  })

  draw(0, [], [1, 3, 0, 1, -10])
  draw(90, [], [2, 3, 0.5, 1, -10])
  draw(220, [confirmed(1, [0, 1, -10]), confirmed(7, [0.5, 1, -10])])
  expect(shot.mock.calls.slice(-2).map((args) => args.slice(5))).toEqual([[false, false], [false, false]])
  expect(update.mock.lastCall?.[5]).toBe(90)

  draw(250, [], [3, 3, 0, 1, -10])
  draw(400, [confirmed(10, [0, 1, -8])])
  expect(shot.mock.lastCall?.slice(5)).toEqual([true, false])
  expect(update.mock.lastCall?.[5]).toBe(250)

  draw(450, [], [4, 3, 0, 1, -10])
  draw(950, [confirmed(12, [0, 1, -10])])
  expect(shot.mock.lastCall?.slice(5)).toEqual([true, true])
  expect(update.mock.lastCall?.[5]).toBe(950)
})
