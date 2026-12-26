import { Bomb, Copy, Ear, MapPin, Radio, Shield, ShieldCheck, Target } from 'lucide-preact'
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
import { callout, isDef, objective, perspective, roundResult, rules, sideName, sideSwapped } from './combatInfo'
import type { Player } from './combatInfo'
import { Medal, RoundFinish } from './Highlights'
import { WeaponProfile } from './combatWeapons'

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
  chain?: number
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
  connecting: 'Connecting…', joining: 'Finding room…', host: 'Hosting', client: 'Joined',
  migrating: 'Switching host…', offline: 'Offline (solo)', error: 'Offline (solo)',
})[room.status]
export const playerCount = (humans: number) => humans + (humans === 1 ? ' player' : ' players')

export function CopyRoomCode({ code }: { code: string }) {
  const [message, setMessage] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setMessage('Copied')
    } catch {
      setMessage('Copy ' + code + ' manually')
    }
  }
  return <span class="room-copy">
    <button type="button" aria-label="Copy room code" title="Copy room code" onClick={() => void copy()}><Copy size={14} /></button>
    {message && <small role="status">{message}</small>}
  </span>
}
const [west, east, north, south] = mapData.bounds
const radarWidth = east - west
const radarHeight = south - north

const RadarMap = memo(() => (
  <g>
    <rect x={west} y={north} width={radarWidth} height={radarHeight} class="radar-floor" />
    {mapData.solids.filter((solid) => !solid.id.startsWith('OUT_')).map(({ id, min: [x, , z], max: [X, , Z] }) =>
      <rect key={id} x={x} y={z} width={X - x} height={Z - z} class="radar-wall" />)}
    {mapData.shutters?.map(({ id, min, max }) => <rect key={'shutter-' + id} x={min[0]} y={min[2]}
      width={max[0] - min[0]} height={max[2] - min[2]} fill="#ffcf50" />)}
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
  const { def, allies } = perspective(view)
  const { bombPosition: [bx, , bz], bombState: state } = view.header
  const planted = state === bombState.planted
  const showBomb = planted || state === bombState.dropped ||
    (!def && view.header.bombSlot !== layout.none && state === bombState.carried)
  const noise = view.view.noiseLevel
  return (
    <div class="radar" aria-label="Radar">
      <svg viewBox={west + ' ' + north + ' ' + radarWidth + ' ' + radarHeight} role="img" aria-label={mapData.displayName}>
        <RadarMap />
        {listener && noise > 2 && <circle cx={listener.position[0]} cy={listener.position[2]} r={reduced ? 3 : noise} class="radar-noise" />}
        {echoes.map(({ position: [x, , z], at, enemy }, index) => {
          const progress = Math.max(0, Math.min(1, (now - at) / 900))
          if (!enemy) return <circle key={index} cx={x} cy={z} r={0.6} class="radar-friendly-echo" opacity={1 - progress} />
          return <g key={index} opacity={Math.max(0.2, 1 - progress)}>
            <circle cx={x} cy={z} r={reduced ? 3 : 1.4 + 3.6 * progress} class="radar-echo" />
            <path d={'M' + x + ' ' + (z - 1.15) + 'l1.15 1.15-1.15 1.15-1.15-1.15z'} class="radar-echo-core" />
          </g>
        })}
        {allies.filter((p) => (p.flags & flags.alive) && p.slot !== listener?.slot)
          .map((p) => <circle key={p.slot} cx={p.position[0]} cy={p.position[2]} r=".95" class="radar-friend" />)}
        {showBomb && <path d={'M' + bx + ' ' + (bz - 1.8) + 'l1.8 1.8-1.8 1.8-1.8-1.8z'}
          class={'radar-bomb' + (state === bombState.carried ? ' carried' : '')} />}
        {listener && <g class="radar-player" transform={'translate(' + listener.position[0] + ' ' + listener.position[2] + ') rotate(' + (-direction * 180 / Math.PI) + ')'}>
          <path class="radar-orientation" d="M0-3 2 2 0 .9-2 2z" />
        </g>}
      </svg>
      {listener && <div class="callout"><MapPin size="1em" aria-hidden="true" /><strong>{callout(listener.position)}</strong></div>}
    </div>
  )
}

function TeamBlock({ players, score, def, mine }: { players: Player[]; score: number; def: boolean; mine: boolean }) {
  const alive = players.filter((p) => p.hp > 0).length
  return <div class={'team-block ' + (mine ? 'mine' : 'theirs')}>
    <span class="team-side"><b>{mine ? 'Allies' : 'Enemies'}</b> {sideName(def)}</span>
    <span class="team-pips" role="img" aria-label={(mine ? 'Allies' : 'Enemies') + ' alive: ' + alive}>
      {players.map((p) => <i key={p.slot} class={p.hp > 0 ? 'alive' : ''} />)}
    </span>
    <strong class="team-score">{score}</strong>
  </div>
}

function MatchBar({ view, pulse, name }: { view: GameView; pulse: boolean; name: (slot: number) => string }) {
  const h = view.header
  const { def, allies, enemies, allyScore, enemyScore } = perspective(view)
  const planted = h.phase === phase.bombPlanted
  const exact = h.phaseTicksLeft / params.tickRate
  const seconds = Math.ceil(exact)
  const clock = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  const ended = h.phase === phase.roundEnd || h.phase === phase.matchEnd
  const task = objective(view, name)
  return <div class="match-status">
    <div class="match-bar">
      <TeamBlock players={allies} score={allyScore} def={def} mine />
      {planted
        ? <div class={'match-clock planted' + (pulse ? ' pulse' : '')} role="timer" aria-label="Bomb planted">
            <Bomb size="1em" aria-hidden="true" /><time>{exact.toFixed(1)}</time>
            <i style={{ transform: 'scaleX(' + Math.min(1, exact / rules.bomb.bombSec) + ')' }} />
          </div>
        : <div class={'match-clock' + (h.phase === phase.live && seconds <= 10 ? ' urgent' : '')}><time>{clock}</time></div>}
      <TeamBlock players={enemies} score={enemyScore} def={!def} mine={false} />
    </div>
    {ended ? null : sideSwapped(view)
        ? <div class="round-banner swap" role="status"><strong>Sides swapped</strong><span>You are now on {sideName(def)}</span></div>
        : <div class={'task-line ' + task.tone}>
            <b>{'R' + h.roundNo + (h.phase === phase.buy ? ' Buy' : '')}</b>
            {def ? <ShieldCheck size="1.1em" aria-hidden="true" /> : <Bomb size="1.1em" aria-hidden="true" />}
            <span>{task.text}</span>
          </div>}
  </div>
}

/** The objective hint is the interaction prompt itself, which is always on screen while it applies. */
function Hint({ id, settings }: { id: Exclude<HintId, 'objective'>; settings: Settings }) {
  const key = (bind: keyof Settings['keys']) => <kbd>{keyLabel(settings.keys[bind])}</kbd>
  const text = {
    move: <>{key('forward')}{key('left')}{key('back')}{key('right')} Move</>,
    shoot: <>{key('fire')} Fire</>,
    buy: <>{key('buy')} Buy {key('autoBuy')} Auto-buy</>,
    walk: <>{key('walk')} Hold to move silently</>,
  }
  return <div class="hint" role="status">{text[id]}</div>
}

export function Crosshair({ settings, gap }: { settings: Settings; gap: number }) {
  return <div class="crosshair" aria-hidden="true" style={{
    '--gap': gap + 'px', '--size': settings.crosshairSize + 'px', '--cross': settings.crosshairColor,
  }}><i /><i /><i /><i /></div>
}

function HitMarker({ hit }: { hit: Hit }) {
  const kill = hit === 'kill' || hit === 'headKill'
  const head = hit === 'head' || hit === 'headKill'
  const shape = <>
    <path d={kill ? 'M5 5l7 7M35 5l-7 7M5 35l7-7M35 35l-7-7' : 'M9 9l6 6M31 9l-6 6M9 31l6-6M31 31l-6-6'} />
    {head && <path d="M20-8l4 4-4 4-4-4z" />}
    {kill && <path d="M-1 14v12M41 14v12M14 41h12" />}
    {kill && !head && <path d="M14-1h12" />}
  </>
  return <svg class={'marker' + (head ? ' head' : '') + (kill ? ' kill' : '')} data-hit={hit} aria-hidden="true" viewBox="0 0 40 40" fill="none">
    <g stroke="#0a131d" stroke-width={kill ? 6.5 : 5}>{shape}</g>
    <g stroke="currentColor" stroke-width={kill ? 3.4 : 2.4}>{shape}</g>
  </svg>
}

function Interaction({ view, settings }: { view: GameView; settings: Settings }) {
  const plant = view.view.interact === interact.plant
  const progress = (plant ? view.header.plantProgress : view.header.defuseProgress) / 255
  const label = plant ? 'Planting' : 'Defusing'
  const total = plant ? rules.bomb.plantSec : rules.bomb.defuseSec
  return <div class="interaction">
    <span><kbd>{keyLabel(settings.keys.use)}</kbd>{progress > 0 ? label : plant ? 'Hold to plant' : 'Hold to defuse'}</span>
    <time>{(total * (1 - progress)).toFixed(1)}</time>
    <div class="meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label={label}>
      <i style={{ transform: 'scaleX(' + progress + ')' }} />
    </div>
  </div>
}

function Armory({ view, settings }: { view: GameView; settings: Settings }) {
  const { local } = view
  const player = view.players.find((p) => p.slot === view.header.localSlot)
  const id = player?.weaponId ?? 0
  const primary = id > 1
  const magazine = primary ? local.magPrimary : local.magPistol
  const reserve = primary ? local.reservePrimary : local.reservePistol
  const weapon = rules.weapons[id]
  const reloading = Boolean((player?.flags ?? 0) & flags.reloading)
  const low = magazine <= (weapon?.magazine ?? 0) / 4
  const fill = reloading ? 1 - local.reloadLeft / Math.max(1, (weapon?.reloadSec ?? 0) * params.tickRate) : magazine / (weapon?.magazine || 1)
  return <div class="hud-weapon">
    <div class="weapon-now">
      <div class="weapon-name"><WeaponProfile id={id} /><span>{weapon?.name}</span></div>
      {id !== 0 && <div class={'ammo' + (low ? ' low' : '')}><strong data-ammo>{magazine}</strong><span class="hud-reserve">/ {reserve}</span></div>}
    </div>
    {id !== 0 && <div class={'meter' + (reloading ? ' reloading' : low ? ' low' : '')} aria-hidden="true">
      <i style={{ transform: 'scaleX(' + Math.max(0, Math.min(1, fill)) + ')' }} /></div>}
    {id !== 0 && (reloading || low) && <div class="reload-note">{reloading ? 'Reloading' :
      reserve ? <><kbd>{keyLabel(settings.keys.reload)}</kbd> Reload</> : magazine ? 'No reserve ammo' : 'Out of ammo'}</div>}
    <div class="weapon-slots" aria-label="Weapon slots">
      {(['primary', 'pistol', 'blade'] as const).map((name, index) => {
        const slot = [local.primaryId, 1, 0][index]
        return <span key={name} class={slot === id ? 'selected' : ''} data-empty={slot === layout.none}>
          <kbd>{keyLabel(settings.keys[name])}</kbd><small>{params.weapons[slot]?.name ?? 'None'}</small>
        </span>
      })}
    </div>
  </div>
}

function Spectator({ view, player, name, killer }: { view: GameView; player?: Player; name: (slot: number) => string; killer?: Kill }) {
  const { def } = perspective(view)
  const fast = Boolean(view.header.flags & layout.snapshotFlags.fastForward)
  const foe = player && isDef(player) !== def
  return <div class={'spectating' + (foe ? ' foe' : '')} role="status">
    {killer && <p>Killed by <span class="enemy-text">{name(killer.killer)}</span><WeaponProfile id={killer.weapon} />{killer.head && <Target size="1.1em" class="head-icon" aria-label="Headshot" />}</p>}
    {player && <div class="spectator-plate">
      <span class="spectator-tag">{foe ? 'Watching enemy' : 'Spectating'}</span>
      <strong>{name(player.slot)}</strong>
      <span class="spectator-hp"><small>HP</small>{player.hp}</span>
      <span class="spectator-weapon"><WeaponProfile id={player.weaponId} /><small>{params.weapons[player.weaponId]?.name}</small></span>
    </div>}
    {fast && <span class="fast-forward">Fast-forward ×4</span>}
  </div>
}

function RoomStrip({ room, backend }: { room: RoomInfo; backend: Backend }) {
  const online = room.status !== 'offline'
  if (!online && backend !== 'webgl2') return null
  const joined = room.status === 'host' || room.status === 'client' || room.status === 'migrating'
  return <div class="room" aria-label="Room">
    {online && <Radio size="1.1em" aria-hidden="true" />}
    {joined && room.code && <><strong>{room.code}</strong><CopyRoomCode key={room.code} code={room.code} /><span>{playerCount(room.humans)}</span></>}
    {online && <span aria-live="polite">{room.status === 'error' ? 'No connection' : roomStatus(room)}</span>}
    {room.ping !== undefined && <span aria-label={'Ping ' + room.ping + ' ms'}>{room.ping} ms</span>}
    {backend === 'webgl2' && <span>WebGL2</span>}
  </div>
}

export function Hud({ view, aim, fov, backend, settings, hit, hitAt, damage, kills, chain = 0, echoes, hint, beepAt, blastAt, roundAt, now, room }: HudFrame & {
  backend: Backend; settings: Settings; room: RoomInfo
}) {
  const own = view.header.localSlot
  const { local, def } = perspective(view)
  const camera = cameraPlayer(view)
  const alive = (local?.hp ?? 0) > 0
  const spectating = view.view.spectateSlot !== layout.none
  const scoped = Boolean((camera?.flags ?? 0) & flags.scoped) && camera?.weaponId === 4
  const spreadPixels = Math.tan(view.view.spreadRad) * window.innerHeight / (2 * Math.tan(fov * Math.PI / 360))
  const gap = settings.dynamicCrosshair ? Math.min(72, 2 + spreadPixels) : 4
  const loud = view.view.noiseLevel > 0
  const buying = view.header.phase === phase.buy
  const showMoney = alive && (buying || now < roundAt + 5000)
  const action = view.view.interact
  const localPos = local?.position ?? view.local.position
  const damageAngle = damage ? (Math.atan2(damage.position[0] - localPos[0], -(damage.position[2] - localPos[2])) + aim.yaw) * 180 / Math.PI : 0
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const name = (slot: number) => playerName(slot, settings, room)
  const confirmed = kills.find(k => k.killer === own && k.team !== k.victimTeam && now - k.at < 1800)
  const result = view.header.phase >= phase.roundEnd ? roundResult(view) : undefined
  const { allyScore, enemyScore } = perspective(view)
  const killer = alive ? undefined : kills.find((k) => k.victim === own && k.killer !== own && now - k.at < 4000)
  const vitals = Math.max(0, Math.min(1, (local?.hp ?? 0) / 100))
  return (
    <div class="hud" data-enemy-color={settings.enemyColor} style={{ '--enemy-color': enemyHex(settings) }} aria-label="Match HUD">
      {scoped && <div class="scope" aria-label="Longbow scope"><div class="scope-lines" /></div>}
      {damage && now - damage.at < 100 && <div class="damage-flash" aria-hidden="true" />}
      {now - blastAt < (reduced ? 280 : 300) && <div class="blast-flash" aria-hidden="true"
        style={{ opacity: reduced ? 0.20 : Math.max(0, 0.75 * (1 - (now - blastAt) / 300)) }} />}
      <Radar view={view} aim={aim} echoes={echoes} now={now} reduced={reduced} />
      <MatchBar view={view} pulse={now - beepAt < 140} name={name} />
      <div class="hud-top-right">
        <RoomStrip room={room} backend={backend} />
        {room.migration && <div class="room-migration" role="status">{room.migration}</div>}
        {kills.length > 0 && <ol class="kill-feed" aria-label="Kill feed" aria-live="polite">
          {kills.map((entry) => <li key={entry.at + ':' + entry.killer + ':' + entry.victim}
            class={entry.killer === own ? 'own-kill' : entry.victim === own ? 'own-death' : ''}>
            <span class={entry.team === def ? 'ally-text' : 'enemy-text'}>{name(entry.killer)}</span>
            <WeaponProfile id={entry.weapon} /><span class="visually-hidden">{params.weapons[entry.weapon]?.name}</span>
            {entry.head && <Target size="1.2em" class="head-icon" aria-label="Headshot" />}
            <span class={entry.victimTeam === def ? 'ally-text' : 'enemy-text'}>{name(entry.victim)}</span>
          </li>)}
        </ol>}
      </div>
      {!result && camera && camera.hp > 0 && !scoped && <Crosshair settings={settings} gap={gap} />}
      {hit && <HitMarker key={hit === 'kill' || hit === 'headKill' ? hitAt : 'hit'} hit={hit} />}
      {alive && damage && now - damage.at < 800 && <svg viewBox="0 0 200 200" class="damage-angle" aria-hidden="true"
        style={{ transform: 'translate(-50%, -50%) rotate(' + damageAngle + 'deg)', opacity: reduced ? 1 : 1 - (now - damage.at) / 800 }}>
        <path d="M58 27a84 84 0 0 1 84 0l-7 13a69 69 0 0 0-26-8l-9-13-9 13a69 69 0 0 0-26 8z" />
      </svg>}
      {alive && (action === interact.plant || action === interact.defuse) && <Interaction view={view} settings={settings} />}
      {confirmed && <Medal rank={chain || 1} key={confirmed.at + ':' + confirmed.victim}
        head={confirmed.head} name={name(confirmed.victim)} />}
      {result && <RoundFinish key={view.header.roundNo} won={result.won} reason={result.text} round={view.header.roundNo}
        final={Math.max(allyScore, enemyScore) >= rules.round.winsRequired} ally={allyScore} enemy={enemyScore} />}
      {alive && <div class="hud-vitals">
        <div class={'health' + (local && local.hp <= 25 ? ' low' : '')}><small>HP</small><strong>{local?.hp}</strong>
          <div class="meter" aria-hidden="true"><i style={{ transform: 'scaleX(' + vitals + ')' }} /></div></div>
        <div class="armor" aria-label={'Armor ' + view.local.armor} data-empty={view.local.armor === 0}>
          <Shield size="1.3em" aria-hidden="true" /><strong>{view.local.armor}</strong></div>
      </div>}
      <div class="hud-center">
        {!alive && <Spectator view={view} player={spectating ? camera : undefined} name={name} killer={killer} />}
        {alive && (hint && hint !== 'objective' ? <Hint id={hint} settings={settings} /> : buying && <div class="hint">
          <kbd>{keyLabel(settings.keys.buy)}</kbd> Buy <kbd>{keyLabel(settings.keys.ready)}</kbd> Ready</div>)}
        {alive && <div class={'noise' + (loud ? ' loud' : '')}><Ear size="1.2em" aria-hidden="true" />{loud ? 'Audible' : 'Silent'}</div>}
      </div>
      {alive && <div class="hud-right">
        {showMoney && <span class="money">${view.local.money.toLocaleString('en-US')}</span>}
        <Armory view={view} settings={settings} />
      </div>}
    </div>
  )
}
