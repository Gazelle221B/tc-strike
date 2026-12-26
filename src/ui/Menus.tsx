import { Bomb } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Backend, GpuError } from '../render/renderer'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { defaultKeys, enemyHex, isBinding, keyLabel } from '../game/settings'
import type { Settings } from '../game/settings'
import { mapData, params } from '../game/sim'
import { ARMOR, itemName, perspective, recommendation, rules, sideName, weaponStats } from './combatInfo'
import { WeaponProfile } from './combatWeapons'
import { CopyRoomCode, Crosshair, playerCount, playerName, roomStatus } from './Hud'
import type { RoomInfo } from '../net/room'
import './combatMenus.css'

function RoomControls({ room, join }: { room: RoomInfo; join: (code: string) => void }) {
  const [code, setCode] = useState('')
  return <div class="room-controls">
    {room.migration && <p class="room-migration" role="status">{room.migration}</p>}
    <div class="room-menu-status" role="status">
      {room.message ?? roomStatus(room)}
      {(room.status === 'host' || room.status === 'client') && room.code &&
        <> · <strong>{room.code}</strong> · {playerCount(room.humans)}</>}
    </div>
    {(room.status === 'host' || room.status === 'client') && room.code && <CopyRoomCode key={room.code} code={room.code} />}
    <form onSubmit={(event) => { event.preventDefault(); join(code) }}>
      <label>Room code<input value={code} maxLength={5} required autoComplete="off" autoCapitalize="characters"
        spellcheck={false} placeholder="ABCDE" onInput={(event) => setCode(event.currentTarget.value.toUpperCase())} /></label>
      <button type="submit" disabled={room.status === 'joining' || room.status === 'migrating'}>Join room</button>
    </form>
  </div>
}

const weaponClass: Record<number, string> = { 2: 'Submachine gun', 3: 'Assault rifle', 4: 'Sniper rifle' }
const dollars = (value: number) => '$' + value.toLocaleString('en-US')

function RackItem({ code, id, price, view, heldId, buy }: {
  code: number; id: number; price: number; view: GameView; heldId: number; buy: (item: number) => void
}) {
  const { money, armor, primaryId } = view.local
  const short = Math.max(0, price - money)
  const full = id === ARMOR && armor === 100
  const owned = id === primaryId
  const state = full ? 'Full' : short ? dollars(short) + ' short' : owned ? 'Equipped' : ''
  const stats = id === ARMOR ? [] : weaponStats(id, heldId)
  return <button type="button" class={'rack-item' + (owned ? ' owned' : '')} onClick={() => buy(id)} disabled={short > 0 || full}
    aria-label={[itemName(id), dollars(price), state].filter(Boolean).join(' ')} aria-describedby={'rack-detail-' + id}>
    <kbd>{code}</kbd>
    <WeaponProfile id={id} />
    <span class="rack-name"><strong>{itemName(id)}</strong><small>{weaponClass[id] ?? 'Reduces damage taken'}</small></span>
    <span class="rack-stats" id={'rack-detail-' + id}>
      {id === ARMOR ? <span class="rack-note">{armor} → 100 armor</span> : stats.map(({ key, label, text, fill, delta, better }) => <span key={key} class="rack-stat">
        <small>{label}</small><b>{text}</b>
        {delta !== 0 && <em class={better > 0 ? 'better' : 'worse'}>{delta > 0 ? '+' : '−'}{Math.abs(delta)}</em>}
        <i aria-hidden="true"><i style={{ width: fill * 100 + '%' }} /></i>
      </span>)}
    </span>
    <span class="rack-price"><strong>{dollars(price)}</strong>{state && <small>{state}</small>}</span>
  </button>
}

export function BuyMenu({ view, settings, buy, autoBuy, close, status, locked }: {
  view: GameView; settings: Settings; buy: (item: number) => void; autoBuy: () => void; close: () => void; status: string
  locked: boolean
}) {
  const recommended = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (!locked) recommended.current?.focus() }, [locked])
  const { money, armor, primaryId } = view.local
  const heldId = primaryId === layout.none ? 1 : primaryId
  const plan = recommendation(money, armor)
  return <div class="overlay menu-layer">
    <section class="menu buy-menu" role="dialog" aria-modal="true" aria-label="Buy menu">
      <header class="menu-header"><h1>Buy</h1>
        <span class="menu-note">{sideName(perspective(view).def)} · {Math.ceil(view.header.phaseTicksLeft / params.tickRate)} s left</span>
        <strong class="money">{dollars(money)}</strong></header>
      <div class="rack">
        <RackItem code={1} id={ARMOR} price={params.economy.armorPrice} view={view} heldId={heldId} buy={buy} />
        {params.weapons.slice(2).map((weapon, index) =>
          <RackItem key={weapon.name} code={index + 2} id={index + 2} price={weapon.price} view={view} heldId={heldId} buy={buy} />)}
      </div>
      <p class="rack-legend">Differences are against your {itemName(heldId)}. Shots to kill assume close-range body hits on full armor.</p>
      <footer class="buy-footer">
        <button ref={recommended} type="button" class="primary" onClick={autoBuy}><kbd>{keyLabel(settings.keys.autoBuy)}</kbd> Auto-buy</button>
        <button type="button" onClick={close}><kbd>{keyLabel(settings.keys.buy)}</kbd> Close</button>
        <p class="feedback" role="status" aria-live="polite">{status || (plan.length ? 'Auto-buy: ' + plan.map(itemName).join(' + ') : 'Nothing to auto-buy')}</p>
      </footer>
    </section>
  </div>
}

export function Scoreboard({ view, settings, room }: { view: GameView; settings: Settings; room: RoomInfo }) {
  const { header: h } = view
  const { def, allies, enemies, allyScore, enemyScore } = perspective(view)
  const { winsRequired, sideSwapAfter } = rules.round
  const untilSwap = sideSwapAfter - h.roundNo
  const teams = [{ mine: true, side: def, players: allies, score: allyScore }, { mine: false, side: !def, players: enemies, score: enemyScore }]
  return <div class="overlay scoreboard-layer">
    <section class="menu scoreboard" aria-label="Scoreboard" style={{ '--enemy-color': enemyHex(settings) }}>
      <header class="menu-header"><h1>{mapData.displayName}</h1>
        <span class="menu-note">Round {h.roundNo} · First to {winsRequired}{untilSwap >= 0 && ' · Sides swap ' + (untilSwap ? 'in ' + (untilSwap + 1) + ' rounds' : 'after this round')}
          {room.ping !== undefined && ' · Ping ' + room.ping + ' ms'}</span></header>
      {teams.map(({ mine, side, players, score }) => <table key={String(mine)} class={mine ? 'mine' : 'theirs'}>
        <thead><tr>
          <th scope="col"><strong>{score}</strong><span>{mine ? 'Allies' : 'Enemies'} · {sideName(side)}</span></th>
          <th scope="col">Kills</th><th scope="col">Deaths</th><th scope="col">Weapon</th><th scope="col">Status</th></tr></thead>
        <tbody>{[...players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.slot - b.slot).map((p) => (
          <tr key={p.slot} class={(p.slot === h.localSlot ? 'local-player' : '') + (p.hp > 0 ? '' : ' dead')}>
            <th scope="row">{playerName(p.slot, settings, room)}{p.slot === h.localSlot && <em>You</em>}
              {mine && !def && p.slot === h.bombSlot && <Bomb size="1em" aria-label="Bomb carrier" />}</th>
            <td>{p.kills}</td><td>{p.deaths}</td>
            <td class="board-weapon">{p.hp > 0 ? <><WeaponProfile id={p.weaponId} /><span>{params.weapons[p.weaponId]?.name}</span></> : '—'}</td>
            <td>{p.hp > 0 ? 'Alive' : 'Dead'}</td>
          </tr>
        ))}</tbody>
      </table>)}
    </section>
  </div>
}

const labels: Record<keyof Settings['keys'], string> = {
  forward: 'Forward', back: 'Back', left: 'Left', right: 'Right', jump: 'Jump',
  crouch: 'Crouch', walk: 'Silent walk', reload: 'Reload', use: 'Plant / defuse',
  primary: 'Primary', pistol: 'Pistol', blade: 'Blade', buy: 'Buy menu', autoBuy: 'Auto-buy',
  inspect: 'Inspect weapon (hold)', previous: 'Last weapon', scoreboard: 'Scoreboard', menu: 'Menu', ready: 'Ready', fullscreen: 'Fullscreen',
  fire: 'Fire', scope: 'Scope', scan: 'Pulse Scan', veil: 'Veil (smoke)', anchor: 'Anchor (motion trap)',
}

const keyGroups: { title: string; keys: (keyof Settings['keys'])[] }[] = [
  { title: 'Movement', keys: ['forward', 'back', 'left', 'right', 'jump', 'crouch', 'walk'] },
  { title: 'Combat', keys: ['fire', 'scope', 'reload', 'use', 'primary', 'pistol', 'blade', 'previous', 'inspect'] },
  { title: 'Gadgets', keys: ['scan', 'veil', 'anchor'] },
  { title: 'Interface', keys: ['buy', 'autoBuy', 'ready', 'scoreboard', 'fullscreen', 'menu'] },
]

function Section({ id, title, children }: { id: string; title: string; children: ComponentChildren }) {
  return <section class="settings-section" id={'settings-' + id} aria-labelledby={'settings-title-' + id}>
    <h2 id={'settings-title-' + id}>{title}</h2><div>{children}</div>
  </section>
}

/** `idle`: opened from the lobby, `resume` returns there. `onLobby`: leave the running match. */
export function SettingsMenu({ settings, update, resume, error, room, join, onLobby, idle = false, backend = window.__tcStrike?.backend }: {
  settings: Settings; update: (patch: Partial<Settings>) => void; resume: () => void; error: string
  room: RoomInfo; join: (code: string) => void; onLobby?: () => void; idle?: boolean; backend?: Backend
}) {
  const content = useRef<HTMLDivElement>(null)
  const [binding, setBinding] = useState<keyof Settings['keys']>()
  const [feedback, setFeedback] = useState('')
  const resumeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => resumeRef.current?.focus(), [])
  const bind = (action: keyof Settings['keys'], code: string) => {
    if (!isBinding(code, action)) {
      setFeedback('That key cannot be bound. Press another')
      return
    }
    const conflict = (Object.keys(settings.keys) as (keyof Settings['keys'])[]).find((key) =>
      key !== action && settings.keys[key] === code && !(
        (key === 'jump' && action === 'ready') || (key === 'ready' && action === 'jump')
      ))
    if (conflict) {
      setFeedback(keyLabel(code) + ' is already bound to ' + labels[conflict])
      return
    }
    update({ keys: { ...settings.keys, [action]: code } })
    setFeedback(labels[action] + ' bound to ' + keyLabel(code))
    setBinding(undefined)
  }
  const captureKey = (event: KeyboardEvent) => {
    if (!binding) {
      if (idle && event.code === 'Escape') { event.preventDefault(); resume() }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (event.code === 'Escape') {
      setBinding(undefined)
      setFeedback('Binding cancelled')
    } else {
      bind(binding, event.code)
    }
  }
  const captureMouse = (event: MouseEvent) => {
    if (binding !== 'fire' && binding !== 'scope') return
    event.preventDefault()
    // The primary button also emits click. Consume it in capture before the underlying control reopens.
    if (event.button === 0 && event.type !== 'click') return
    event.stopPropagation()
    bind(binding, 'Mouse' + event.button)
  }
  const slider = (key: 'sensitivity' | 'scopeSensitivity' | 'fov' | 'volume' | 'effectsVolume' | 'radioVolume' | 'musicVolume' | 'renderScale' | 'crosshairSize',
    name: string, min: number, max: number, step: number, unit: '' | '°' | 'px' | '%' = '') => {
    const value = unit === '%' ? Math.round(settings[key] * 100) + '%' : settings[key] + unit
    return <label class="setting"><span>{name}</span><span class="slider"><input type="range" min={min} max={max} step={step} aria-valuetext={value}
      value={settings[key]} onInput={(event) => update({ [key]: event.currentTarget.valueAsNumber })} />
      <output>{value}</output></span></label>
  }
  const toggle = (key: 'invertY' | 'dynamicCrosshair' | 'shadows' | 'fields' | 'clouds' | 'performanceHud', name: string) => (
    <label class="setting"><span>{name}</span><input type="checkbox" role="switch" checked={settings[key]}
      onChange={(event) => update({ [key]: event.currentTarget.checked })} /></label>
  )
  const scale = window.devicePixelRatio * settings.renderScale
  const sections = [['aim', 'Aim'], ['video', 'Video'], ['audio', 'Audio'], ['match', 'Match'], ['keys', 'Controls'],
    ...idle ? [] : [['online', 'Online']]]
  const jump = (id: string) => {
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    content.current?.querySelector('#settings-' + id)?.scrollIntoView({ behavior, block: 'start' })
  }
  return <div class="overlay menu-layer">
    <section class="menu settings-menu" role="dialog" aria-modal="true" aria-label="Settings" onKeyDownCapture={captureKey}
      onMouseDownCapture={captureMouse} onClickCapture={e => { if (e.detail > 0) captureMouse(e) }}
      onContextMenu={(event) => event.preventDefault()}>
      <header class="menu-header"><h1>Settings</h1>
        {!idle && onLobby && <button type="button" onClick={onLobby}>Leave to lobby</button>}
        <button ref={resumeRef} type="button" class="primary" onClick={resume}>{idle ? 'Back' : 'Resume'}</button></header>
      {error && <p class="feedback error" role="alert">{error}</p>}
      <div class="settings-body">
        <nav class="settings-nav" aria-label="Settings sections">
          {sections.map(([id, title]) => <button type="button" key={id} onClick={() => jump(id)}>{title}</button>)}
        </nav>
        <div class="settings-content" ref={content}>
          <Section id="aim" title="Aim">
            <div class="crosshair-preview" aria-hidden="true">
              {['pale', 'dark'].map((ground) => <div key={ground} class={ground}><Crosshair settings={settings} gap={4} /></div>)}</div>
            {slider('sensitivity', 'Sensitivity', 0.1, 10, 0.1)}
            {slider('scopeSensitivity', 'Scope sensitivity', 0.2, 2, 0.1)}
            {toggle('invertY', 'Invert Y axis')}
            {slider('crosshairSize', 'Crosshair size', 2, 16, 1, 'px')}
            <label class="setting"><span>Crosshair color</span><input type="color" value={settings.crosshairColor}
              onInput={(e) => update({ crosshairColor: e.currentTarget.value })} /></label>
            {toggle('dynamicCrosshair', 'Dynamic crosshair')}
          </Section>
          <Section id="video" title="Video">
            {backend && <div class="setting"><span>Renderer</span><strong>{backend === 'webgpu' ? 'WebGPU' : 'WebGL2 (compatibility)'}</strong></div>}
            <div class="setting"><span>Render resolution</span><strong>{Math.round(window.innerWidth * scale)} × {Math.round(window.innerHeight * scale)}</strong></div>
            {slider('renderScale', 'Render scale', 0.5, 1, 0.05, '%')}
            {slider('fov', 'Vertical FOV', 60, 90, 1, '°')}
            {toggle('shadows', 'Shadows')}
            {toggle('fields', 'Volumetric fields')}
            {toggle('clouds', 'Volumetric sky')}
            {toggle('performanceHud', 'Performance HUD')}
          </Section>
          <Section id="audio" title="Audio">
            {slider('volume', 'Master volume', 0, 1, 0.05, '%')}
            {slider('effectsVolume', 'Effects volume', 0, 1, 0.05, '%')}
            {slider('musicVolume', 'Music volume', 0, 1, 0.05, '%')}
            <label class="setting"><span>Radio</span><select aria-label="Radio" value={settings.radio}
              onChange={(e) => update({ radio: e.currentTarget.value as Settings['radio'] })}>
              <option value="en">English</option><option value="ja">Japanese</option><option value="off">Off</option>
            </select></label>
            {slider('radioVolume', 'Radio volume', 0, 1, 0.05, '%')}
          </Section>
          <Section id="match" title="Match">
            <label class="setting"><span>Player name</span><input value={settings.name} maxLength={16}
              onChange={(e) => update({ name: e.currentTarget.value })} /></label>
            <label class="setting"><span>Bot difficulty</span><select value={settings.botDifficulty}
              onChange={(e) => update({ botDifficulty: e.currentTarget.value as Settings['botDifficulty'] })}>
              <option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option>
            </select></label>
            {room.status === 'client' && <p class="setting-note">The host sets bot difficulty in this room.</p>}
            <label class="setting"><span>Enemy color</span><select value={settings.enemyColor}
              onChange={(e) => update({ enemyColor: e.currentTarget.value as Settings['enemyColor'] })}>
              <option value="red">Red</option><option value="yellow">Yellow</option>
            </select></label>
          </Section>
          <Section id="keys" title="Controls">
            <p class="feedback key-feedback" role="status" aria-live="polite">{feedback}</p>
            <div class="key-settings">
              {keyGroups.map(({ title, keys }) => <div key={title}><h3>{title}</h3>
                {keys.map((key) => <div class="setting" key={key}>
                  <span>{labels[key]}</span><button type="button" disabled={key === 'menu'} aria-label={labels[key] + ' key'}
                    aria-pressed={binding === key} onClick={() => { setBinding(key); setFeedback(key === 'fire' || key === 'scope' ? 'Press a key or mouse button. Esc cancels' : 'Press a new key. Esc cancels') }}>
                    {binding === key ? 'Press key' : keyLabel(settings.keys[key])}
                  </button>
                </div>)}
              </div>)}
            </div>
            <button type="button" onClick={() => {
              update({ keys: { ...defaultKeys } }); setBinding(undefined); setFeedback('Default keys restored')
            }}>Reset keys to default</button>
          </Section>
          {!idle && <Section id="online" title="Online"><RoomControls room={room} join={join} /></Section>}
        </div>
      </div>
    </section>
  </div>
}

export function GpuMenu({ error, forced, retry, compatibility }: {
  error: GpuError; forced: boolean; retry: () => void; compatibility: () => void
}) {
  const [clipboard, setClipboard] = useState<'ready' | 'copied' | 'manual'>('ready')
  const detail = error.cause instanceof Error ? error.cause.message : String(error.cause ?? '')
  const report = [error.code, error.message, detail, 'WebGPU: ' + Boolean(navigator.gpu), navigator.userAgent]
    .filter(Boolean).join('\n')
  async function copy() {
    try {
      await navigator.clipboard.writeText(report)
      setClipboard('copied')
    } catch {
      setClipboard('manual')
    }
  }
  return (
    <div class="overlay">
      <section class="menu gpu-menu" aria-label="GPU error">
        <p role="alert" class="error-code">{error.code}</p>
        <h1>{error.message}</h1>
        {detail && <p>{detail}</p>}
        <div class="setting"><span>WebGPU</span><strong>{navigator.gpu ? 'Supported by browser' : 'Not supported by browser'}</strong></div>
        <div class="setting"><span>Requested renderer</span><strong>{forced ? 'WebGL2 (compatibility)' : 'WebGPU'}</strong></div>
        <div class="actions">
          <button type="button" class="primary" onClick={retry}>Try again</button>
          {!forced && <button type="button" onClick={compatibility}>Launch in compatibility mode (WebGL2)</button>}
          <button type="button" onClick={copy}>Copy diagnostics</button>
        </div>
        {clipboard === 'copied' && <p class="feedback" role="status">Diagnostics copied.</p>}
        {clipboard === 'manual' && <pre role="status">{report}</pre>}
      </section>
    </div>
  )
}

export function StatusMenu({ title, detail, reload }: { title: string; detail?: string; reload?: boolean }) {
  return (
    <div class="overlay">
      <section class="menu status-menu" aria-live="polite">
        <h1>{title}</h1>
        {detail && <p>{detail}</p>}
        {reload && <div class="actions"><button type="button" class="primary"
          onClick={() => location.reload()}>Reload</button></div>}
      </section>
    </div>
  )
}
