export const SETTINGS_KEY = 'tc-strike:settings:v1'

export const defaultKeys = {
  forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD', jump: 'Space',
  crouch: 'KeyZ', walk: 'ShiftLeft', reload: 'KeyR', use: 'KeyE',
  primary: 'Digit1', pistol: 'Digit2', blade: 'Digit3', buy: 'KeyB', autoBuy: 'KeyF',
  inspect: 'KeyI', previous: 'KeyQ', scoreboard: 'Tab', menu: 'Escape', ready: 'Space', fullscreen: 'F11',
  fire: 'Mouse0', scope: 'Mouse2', scan: 'KeyC', veil: 'KeyV', anchor: 'KeyX',
}

export const hintIds = ['move', 'shoot', 'buy', 'walk', 'objective'] as const
export type HintId = typeof hintIds[number]

export interface Settings {
  sensitivity: number
  scopeSensitivity: number
  invertY: boolean
  fov: number
  volume: number
  effectsVolume: number
  radio: 'en' | 'ja' | 'off'
  radioVolume: number
  musicVolume: number
  fields: boolean
  clouds: boolean
  performanceHud: boolean
  crosshairColor: string
  crosshairSize: number
  dynamicCrosshair: boolean
  enemyColor: 'red' | 'yellow'
  shadows: boolean
  renderScale: number
  botDifficulty: 'easy' | 'normal' | 'hard'
  name: string
  hintsDone: HintId[]
  keys: typeof defaultKeys
}

export function enemyHex(settings: Settings) {
  return settings.enemyColor === 'yellow' ? '#ffd400' : '#e14b52'
}

export const defaultSettings: Settings = {
  sensitivity: 2, scopeSensitivity: 1, invertY: false, fov: 74, volume: 0.8, effectsVolume: 1,
  radio: 'en', radioVolume: 0.8, musicVolume: 0.5, fields: true, clouds: true, performanceHud: false,
  crosshairColor: '#eef0f4', crosshairSize: 6, dynamicCrosshair: true, enemyColor: 'red',
  shadows: true, renderScale: 1, botDifficulty: 'normal', name: 'Player', keys: defaultKeys, hintsDone: [],
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
}

function number(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value)) : fallback
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

const keyCode = /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|(?:Control|Shift|Alt|Meta)(?:Left|Right)|Arrow(?:Up|Down|Left|Right)|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter|Equal|Comma)|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|CapsLock|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash|IntlRo|IntlYen|KanaMode|Convert|NonConvert)$/

export function isBinding(code: string, action?: keyof Settings['keys']) {
  return keyCode.test(code) || ((action === 'fire' || action === 'scope') && /^Mouse[0-4]$/.test(code))
}

export function keyLabel(code: string) {
  if (code === 'Mouse0') return 'LMB'
  if (code === 'Mouse2') return 'RMB'
  if (code.startsWith('Mouse')) return 'Mouse ' + (Number(code.at(-1)) + 1)
  return code.replace(/^(?:Key|Digit)(?=.)/, '').replace(/Left$/, ' L').replace(/Right$/, ' R')
}

export function sanitizeSettings(value: unknown): Settings {
  const s = object(value)
  const keys = { ...defaultKeys }
  const storedKeys = object(s.keys)
  for (const action of Object.keys(keys) as (keyof typeof keys)[]) {
    const code = storedKeys[action]
    if (action !== 'menu' && typeof code === 'string' && isBinding(code, action)) keys[action] = code
  }
  // Existing bindings take priority over newly introduced controls.
  for (const gadget of ['inspect', 'scan', 'veil', 'anchor'] as const) {
    if (!Object.keys(keys).some(k => k !== gadget && keys[k as keyof typeof keys] === keys[gadget])) continue
    const spare = Array.from('GTHYUIJKLMNOPZQASWEDFRBCXV', key => 'Key' + key)
      .find(code => !Object.values(keys).includes(code))
    if (spare) keys[gadget] = spare
  }
  const d = defaultSettings
  const name = typeof s.name === 'string' ? Array.from(s.name.trim()).slice(0, 16).join('') : ''
  return {
    sensitivity: number(s.sensitivity, 0.1, 10, d.sensitivity),
    scopeSensitivity: number(s.scopeSensitivity, 0.2, 2, d.scopeSensitivity),
    invertY: boolean(s.invertY, d.invertY), fov: number(s.fov, 60, 90, d.fov),
    volume: number(s.volume, 0, 1, d.volume), effectsVolume: number(s.effectsVolume, 0, 1, d.effectsVolume),
    radio: s.radio === 'ja' || s.radio === 'off' ? s.radio : d.radio,
    radioVolume: number(s.radioVolume, 0, 1, d.radioVolume),
    musicVolume: number(s.musicVolume, 0, 1, d.musicVolume),
    fields: boolean(s.fields, d.fields), clouds: boolean(s.clouds, d.clouds), performanceHud: boolean(s.performanceHud, d.performanceHud),
    crosshairColor: typeof s.crosshairColor === 'string' && /^#[0-9a-f]{6}$/i.test(s.crosshairColor)
      ? s.crosshairColor : d.crosshairColor,
    crosshairSize: number(s.crosshairSize, 2, 16, d.crosshairSize),
    dynamicCrosshair: boolean(s.dynamicCrosshair, d.dynamicCrosshair),
    enemyColor: s.enemyColor === 'yellow' ? 'yellow' : d.enemyColor,
    shadows: boolean(s.shadows, d.shadows), renderScale: number(s.renderScale, 0.5, 1, d.renderScale),
    botDifficulty: s.botDifficulty === 'easy' || s.botDifficulty === 'hard' ? s.botDifficulty : d.botDifficulty,
    name: name || d.name, keys,
    hintsDone: hintIds.filter((id) => Array.isArray(s.hintsDone) && s.hintsDone.includes(id)),
  }
}

export function loadSettings(storage?: Pick<Storage, 'getItem'>): Settings {
  try {
    const saved = (storage ?? window.localStorage).getItem(SETTINGS_KEY)
    return sanitizeSettings(saved === null ? null : JSON.parse(saved))
  } catch {
    return sanitizeSettings(null)
  }
}

export function saveSettings(settings: Settings): void {
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(sanitizeSettings(settings)))
}
