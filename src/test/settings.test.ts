import { describe, expect, it } from 'vitest'
import { defaultSettings, loadSettings, sanitizeSettings, SETTINGS_KEY } from '../game/settings'

describe('settings', () => {
  it('uses defaults for missing storage, corrupt JSON and wrong field types', () => {
    expect(sanitizeSettings(null)).toEqual(defaultSettings)
    expect(sanitizeSettings({
      sensitivity: '2', scopeSensitivity: NaN, fov: Infinity, invertY: 1, volume: [],
      effectsVolume: {}, crosshairColor: 'red', crosshairSize: '6', dynamicCrosshair: null,
      enemyColor: 'blue', shadows: 'true', renderScale: null, botDifficulty: 2, name: '   ',
      keys: { forward: 'W', crouch: false, menu: 'KeyP' },
    })).toEqual(defaultSettings)
    expect(loadSettings({ getItem: () => '{' })).toEqual(defaultSettings)
    expect(loadSettings({ getItem: () => { throw new Error('storage denied') } })).toEqual(defaultSettings)
  })

  it('clamps numeric fields and preserves valid options and KeyboardEvent.code bindings', () => {
    const value = sanitizeSettings({
      sensitivity: -1, scopeSensitivity: 8, fov: 100, invertY: true, volume: -0.5,
      effectsVolume: 1.2, crosshairColor: '#ffffff', crosshairSize: 22, dynamicCrosshair: false,
      enemyColor: 'yellow', shadows: false, renderScale: 0.1, botDifficulty: 'hard',
      hintsDone: ['walk', 'move', 'walk', 'invalid', 5],
      name: '  123456789012345🎯Z  ', keys: { forward: 'ArrowUp', left: 'IntlYen', menu: 'KeyP', fire: 'KeyV', scope: 'Mouse1' },
    })
    expect(value).toEqual({
      sensitivity: 0.1, scopeSensitivity: 2, fov: 90, invertY: true, volume: 0,
      effectsVolume: 1, crosshairColor: '#ffffff', crosshairSize: 16, dynamicCrosshair: false,
      enemyColor: 'yellow', shadows: false, renderScale: 0.5, botDifficulty: 'hard',
      hintsDone: ['move', 'walk'],
      name: '123456789012345🎯', keys: { ...defaultSettings.keys, forward: 'ArrowUp', left: 'IntlYen', fire: 'KeyV', scope: 'Mouse1' },
    })
    expect(loadSettings({ getItem: (key) => {
      expect(key).toBe(SETTINGS_KEY)
      return JSON.stringify(value)
    } })).toEqual(value)
  })
})
