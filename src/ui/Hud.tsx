import { Bomb, Copy, Crosshair, Ear, Heart, Radio, Shield, Skull, Sword, Target, Zap } from 'lucide-preact'
import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import type { RoomInfo } from '../net/room'
import { decodeAngles } from '../game/input'
import { layout } from '../game/layout'
import type { GameView, Vec3 } from '../game/layout'
import { cameraPlayer } from '../game/session'
import type { Aim, Echo } from '../game/session'
import { enemyHex, keyLabel } from '../game/settings'
import type { HintId, Settings } from '../game/settings'
import { mapData, params } from '../game/sim'
import type { Backend } from '../render/renderer'

export type Hit = 'body' | 'head' | 'kill' | 'headKill'
export interface Kill { at: number; killer: number; victim: number; weapon: number; head: boolean; team: boolean; victimTeam: boolean }
export interface HudFrame {
  view: GameView
  aim: Aim
  fov: number
  now: number
  hit?: Hit
  hitAt: number
  damage?: { position: Vec3; at: number }
  kills: Kill[]
  echoes: Echo[]
  hint?: HintId
  beepAt: number
  blastAt: number
  roundAt: number
}

const { phase, playerFlags: flags, bombState, interact } = layout
export const playerName = (slot: number, settings: Settings, room: RoomInfo) =>
  slot === room.localSlot ? settings.name : room.members.find((p) => p.slot === slot)?.name ?? 'Bot ' + slot

export const roomStatus = (room: RoomInfo) => ({
  connecting: '接続中…', joining: '参加先を検索中…', host: 'ホスト', client: '参加中',
  migrating: 'ホスト移行中…', offline: 'オフライン（ソロ）', error: 'オフライン（ソロ）',
})[room.status]

export function CopyRoomCode({ code }: { code: string }) {
  const [message, setMessage] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setMessage('コピーしました')
    } catch {
      setMessage(code + ' を手動でコピーしてください')
    }
  }
  return <span class="room-copy">
    <button type="button" aria-label="部屋コードをコピー" title="コピー" onClick={() => void copy()}><Copy size={14} /></button>
    {message && <small role="status">{message}</small>}
  </span>
}
const [west, east, north, south] = mapData.bounds
const radarWidth = east - west
const radarHeight = south - north
const weaponIcons = [Sword, Crosshair, Zap, Crosshair, Target]
const localDef = (view: GameView) => Boolean((view.players.find((p) => p.slot === view.header.localSlot)?.flags ?? 0) & flags.def)

const RadarMap = memo(() => (
  <g>
    <rect x={west} y={north} width={radarWidth} height={radarHeight} class="radar-floor" />
    {mapData.solids.filter((solid) => !solid.id.startsWith('OUT_')).map(({ id, min: [x, , z], max: [X, , Z] }) =>
      <rect key={id} x={x} y={z} width={X - x} height={Z - z} class="radar-wall" />)}
    {mapData.sites.map(({ id, bounds: [x, X, z, Z] }) =>
      <g key={id} class="radar-site">
        <rect x={x} y={z} width={X - x} height={Z - z} />
        <text x={(x + X) / 2} y={(z + Z) / 2} dominant-baseline="central" text-anchor="middle">{id}</text>
      </g>)}
  </g>
))

function Radar({ view, aim, echoes, now, reduced }: Pick<HudFrame, 'view' | 'aim' | 'echoes' | 'now'> & { reduced: boolean }) {
  const watching = view.view.spectateSlot !== layout.none
  const listener = cameraPlayer(view)
  const direction = watching && listener ? decodeAngles(listener.yaw, listener.pitch).yaw : aim.yaw
  const def = localDef(view)
  const { bombPosition: [bx, , bz], bombState: state } = view.header
  const showBomb = state === bombState.planted || state === bombState.dropped ||
    (!def && view.header.bombSlot !== layout.none && state === bombState.carried)
  return (
    <div class="hud-card radar" aria-label="レーダー">
      <svg viewBox={west + ' ' + north + ' ' + radarWidth + ' ' + radarHeight} role="img" aria-label={mapData.displayName}>
        <RadarMap />
        {view.players.filter((p) => (p.flags & flags.alive) && Boolean(p.flags & flags.def) === def && p.slot !== listener?.slot)
          .map((p) => <circle key={p.slot} cx={p.position[0]} cy={p.position[2]} r=".66" class="radar-friend" />)}
        {echoes.map(({ position: [x, , z], at, enemy }, index) => {
          const progress = Math.max(0, Math.min(1, (now - at) / 900))
          const radius = enemy ? (reduced ? 3 : 2.5 + 1.7 * progress) : 0.55
          return <circle key={index} cx={x} cy={z} r={radius}
            class={enemy ? 'radar-echo' : 'radar-friendly-echo'} opacity={Math.max(0.25, 1 - progress)} />
        })}
        {showBomb && <path d={'M' + bx + ' ' + (bz - 1.55) + 'l1.55 1.55-1.55 1.55-1.55-1.55z'} class="radar-bomb" />}
        {listener && <g class="radar-player" transform={'translate(' + listener.position[0] + ' ' + listener.position[2] + ') rotate(' + (-direction * 180 / Math.PI) + ')'}>
          <path class="radar-orientation" d="M0-4.8 2.1-0.6 0-1.6 -2.1-0.6z" />
          <circle r="1.06" class="radar-self" />
        </g>}
      </svg>
    </div>
  )
}

function RoundStatus({ view, pulse }: { view: GameView; pulse: boolean }) {
  const h = view.header
  const planted = h.phase === phase.bombPlanted
  const seconds = Math.ceil(h.phaseTicksLeft / params.tickRate)
  const clock = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  const team = (def: boolean) => view.players.filter((p) => Boolean(p.flags & flags.def) === def)
  const dots = (def: boolean) => <span class="team-dots" aria-label={team(def).filter((p) => p.hp > 0).length + ' 人生存'}>
    {team(def).map((p) => <i key={p.slot} class={p.hp > 0 ? 'alive' : ''} />)}
  </span>
  const ended = h.phase === phase.roundEnd || h.phase === phase.matchEnd
  const result = h.winner === layout.winner.atk ? 'ATK 勝利' : 'DEF 勝利'
  return <div class="round-status">
    <div class="hud-card score">
      <span class="team-score"><small>ATK</small><strong>{h.scoreAtk}</strong>{dots(false)}</span>
      {planted
        ? <span class={'bomb-status' + (pulse ? ' pulse' : '')} aria-label="ボム設置済み"><Bomb size={21} /></span>
        : <time class={h.phase === phase.live && seconds <= 10 ? 'warn' : ''}>{clock}</time>}
      <span class="team-score">{dots(true)}<strong>{h.scoreDef}</strong><small>DEF</small></span>
    </div>
    <span class="phase-label">
      {h.phase === phase.buy ? 'ラウンド ' + h.roundNo + ' · 購入' : ended ? result +
        (h.phase === phase.matchEnd ? ' · 再戦準備' : ' · ラウンド終了') : 'ラウンド ' + h.roundNo}
    </span>
  </div>
}

function Hint({ id, settings, action }: { id: HintId; settings: Settings; action: number }) {
  const key = (bind: keyof Settings['keys']) => keyLabel(settings.keys[bind])
  const text = {
    move: key('forward') + ' / ' + key('left') + ' / ' + key('back') + ' / ' + key('right') + ' で移動',
    shoot: key('fire') + ' で射撃',
    buy: key('buy') + ' で購入 / ' + key('autoBuy') + ' でおすすめ購入',
    walk: key('walk') + ' を押して静かに歩く',
    objective: key('use') + ' 長押しで' + (action === interact.defuse ? '解除' : '設置'),
  }
  return <div class="hud-card hint" role="status">{text[id]}</div>
}

export function Hud({ view, aim, fov, backend, settings, hit, hitAt, damage, kills, echoes, hint, beepAt, blastAt, roundAt, now, room }: HudFrame & {
  backend: Backend; settings: Settings; room: RoomInfo
}) {
  const local = view.players.find((p) => p.slot === view.header.localSlot)
  const camera = cameraPlayer(view)
  const hp = camera?.hp ?? 0
  const weaponId = camera?.weaponId ?? 0
  const spectating = view.view.spectateSlot !== layout.none
  const magazine = weaponId > 1 ? view.local.magPrimary : view.local.magPistol
  const reserve = weaponId > 1 ? view.local.reservePrimary : view.local.reservePistol
  const scoped = Boolean((camera?.flags ?? 0) & flags.scoped) && weaponId === 4
  const spreadPixels = Math.tan(view.view.spreadRad) * window.innerHeight / (2 * Math.tan(fov * Math.PI / 360))
  const gap = settings.dynamicCrosshair ? Math.min(72, 2 + spreadPixels) : 4
  const kill = hit === 'kill' || hit === 'headKill'
  const head = hit === 'head' || hit === 'headKill'
  const loud = view.view.noiseLevel > 0
  const buying = view.header.phase === phase.buy
  const showMoney = buying || now < roundAt + 5000
  const action = view.view.interact
  const progress = action === interact.plant ? view.header.plantProgress : action === interact.defuse ? view.header.defuseProgress : 0
  const localPos = local?.position ?? view.local.position
  const damageAngle = damage ? (Math.atan2(damage.position[0] - localPos[0], -(damage.position[2] - localPos[2])) + aim.yaw) * 180 / Math.PI : 0
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  return (
    <div class="hud" data-enemy-color={settings.enemyColor} style={{ '--enemy-color': enemyHex(settings) }} aria-label="プレイ情報">
      {scoped && <div class="scope" aria-label="Longbow スコープ"><div class="scope-lines" /></div>}
      {damage && now - damage.at < 100 && <div class="damage-flash" aria-hidden="true" />}
      {now - blastAt < (reduced ? 280 : 300) && <div class="blast-flash" aria-hidden="true"
        style={{ opacity: reduced ? 0.20 : Math.max(0, 0.75 * (1 - (now - blastAt) / 300)) }} />}
      <Radar view={view} aim={aim} echoes={echoes} now={now} reduced={reduced} />
      <RoundStatus view={view} pulse={now - beepAt < 140} />
      <div class="hud-top-right">
        <div class="hud-card room" aria-label="部屋">
          <Radio size={14} aria-hidden="true" />
          {(room.status === 'host' || room.status === 'client' || room.status === 'migrating') && room.code &&
            <><strong>{room.code}</strong><CopyRoomCode key={room.code} code={room.code} /><span>{room.humans} 人</span></>}
          <span aria-live="polite">{roomStatus(room)}</span>
          {room.ping !== undefined && <small aria-label="往復時間">{room.ping} ms</small>}
          {backend === 'webgl2' && <small>WebGL2</small>}
        </div>
        {room.migration && <div class="hud-card room-migration" role="status">{room.migration}</div>}
        {kills.length > 0 && <ol class="kill-feed" aria-label="キルフィード" aria-live="polite">
          {kills.map((entry) => {
            const WeaponIcon = weaponIcons[entry.weapon] ?? Crosshair
            return <li key={entry.at + ':' + entry.killer + ':' + entry.victim}>
              <span class={entry.team === localDef(view) ? 'ally-text' : 'enemy-text'}>{playerName(entry.killer, settings, room)}</span>
              <WeaponIcon size={13} aria-hidden="true" /><small>{params.weapons[entry.weapon]?.name}</small>
              {entry.head && <Target size={15} class="head-icon" aria-label="ヘッドショット" />}
              <span class={entry.victimTeam === localDef(view) ? 'ally-text' : 'enemy-text'}>{playerName(entry.victim, settings, room)}</span>
            </li>
          })}
        </ol>}
      </div>
      {camera && camera.hp > 0 && !scoped && <div class="crosshair" aria-hidden="true" style={{
        '--gap': gap + 'px', '--size': settings.crosshairSize + 'px', '--cross': settings.crosshairColor,
      }}><i /><i /><i /><i /></div>}
      {hit && <svg key={kill ? hitAt : 'hit'} class={'marker' + (head ? ' head' : '') + (kill ? ' kill' : '')}
        data-hit={hit} aria-hidden="true"
        viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width={kill ? 2.6 : 1.8}>
        <path d="M5 5l7 7m15-7-7 7M5 27l7-7m15 7-7-7" />
        {kill && <circle cx="16" cy="16" r="13" />}
      </svg>}
      {damage && now - damage.at < 800 && <svg viewBox="0 0 160 160" class="damage-angle" aria-hidden="true"
        style={{ transform: 'translate(-50%, -50%) rotate(' + damageAngle + 'deg)', opacity: reduced ? 1 : 1 - (now - damage.at) / 800 }}>
        <path d="M48 23a65 65 0 0 1 64 0" />
      </svg>}
      {action !== interact.none && action !== interact.pickup && hp > 0 &&
        <div class="hud-card objective">
          <svg viewBox="0 0 32 32" role="progressbar" aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100 / 255)} aria-label={action === interact.plant ? '設置' : '解除'}>
            <circle cx="16" cy="16" r="12" pathLength="100" /><circle cx="16" cy="16" r="12" pathLength="100"
              stroke-dasharray={(progress * 100 / 255) + ' 100'} class="objective-progress" />
          </svg>
          <span><kbd>{keyLabel(settings.keys.use)}</kbd> 長押しで{action === interact.plant ? '設置' : '解除'}</span>
        </div>}
      <div class="hud-card hud-vitals">
        <div><Heart size={16} /><small>HP</small><strong class={hp <= 25 ? 'low' : ''}>{hp}</strong></div>
        {!spectating && <div><Shield size={16} /><small>アーマー</small><strong>{view.local.armor}</strong></div>}
      </div>
      <div class="hud-center">
        {spectating && <div class="hud-card spectating" role="status"><Skull size={14} /> 観戦 · {playerName(view.view.spectateSlot, settings, room)}
          {Boolean(view.header.flags & layout.snapshotFlags.fastForward) && <strong>×4</strong>}</div>}
        {!spectating && hp === 0 && Boolean(view.header.flags & layout.snapshotFlags.fastForward) &&
          <div class="hud-card spectating" role="status">早送り <strong>×4</strong></div>}
        {hint && <Hint id={hint} settings={settings} action={action} />}
        <div class={'hud-card noise' + (loud ? ' warn' : '')}><Ear size={17} aria-hidden="true" /> {loud ? '音あり' : '静か'}</div>
      </div>
      <div class="hud-card hud-weapon">
        <div class="weapon-row">
          <div><small>{camera?.hp === 0 ? '—' : params.weapons[weaponId]?.name}</small>
            {!spectating && weaponId !== 0 && <div><strong data-ammo>{magazine}</strong><span class="hud-reserve"> / {reserve}</span></div>}</div>
          {showMoney && <span class="money">${view.local.money.toLocaleString('en-US')}</span>}
        </div>
        <div class="weapon-slots" aria-label="武器スロット">
          {(['primary', 'pistol', 'blade'] as const).map((name, index) => {
            const id = [view.local.primaryId, 1, 0][index]
            return <span key={name} class={id === weaponId ? 'selected' : ''} data-empty={id === layout.none}>
              <kbd>{keyLabel(settings.keys[name])}</kbd><small>{params.weapons[id]?.name ?? '—'}</small>
            </span>
          })}
        </div>
      </div>
    </div>
  )
}
