import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import type { Settings } from '../game/settings'
import type { Backend } from '../render/renderer'
import { params } from '../game/sim'

export type Hit = 'body' | 'head' | 'kill' | 'headKill'

export function Hud({ view, backend, settings, hit, fov }: {
  view: GameView; backend: Backend; settings: Settings; hit?: Hit; fov: number
}) {
  const local = view.players.find((p) => p.slot === view.header.localSlot)
  const hp = local?.hp ?? 0
  const weaponId = local?.weaponId ?? 0
  const primary = weaponId > 1
  const magazine = primary ? view.local.magPrimary : view.local.magPistol
  const reserve = primary ? view.local.reservePrimary : view.local.reservePistol
  const scoped = fov < settings.fov
  const spreadPixels = Math.tan(view.view.spreadRad) * window.innerHeight / (2 * Math.tan(fov * Math.PI / 360))
  const gap = settings.dynamicCrosshair ? Math.min(72, 2 + spreadPixels) : 4
  const kill = hit === 'kill' || hit === 'headKill'
  const head = hit === 'head' || hit === 'headKill'
  const phase = view.header.phase
  const phaseText = phase === layout.phase.buy ? '準備中' :
    phase === layout.phase.roundEnd ? 'ラウンド終了' :
    phase === layout.phase.matchEnd ? 'マッチ終了' : ''
  return (
    <div class="hud" aria-label="プレイ情報">
      {backend === 'webgl2' && <span class="hud-badge">WebGL2 互換</span>}
      {phaseText && <div class="hud-phase">{phaseText}</div>}
      {scoped && <div class="scope" />}
      <div class="crosshair" aria-hidden="true" style={{
        '--gap': gap + 'px', '--size': settings.crosshairSize + 'px', '--cross': settings.crosshairColor,
      }}><i /><i /><i /><i /></div>
      {hit && <svg class={'marker' + (head ? ' head' : '')} data-hit={hit} aria-hidden="true"
        viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width={kill ? 2.6 : 1.8}>
        <path d="M5 5l7 7m15-7-7 7M5 27l7-7m15 7-7-7" />
        {kill && <circle cx="16" cy="16" r="13" />}
      </svg>}
      <div class="hud-card hud-vitals">
        <div><small>HP</small><strong class={hp <= 25 ? 'low' : ''}>{hp}</strong></div>
        <div><small>アーマー</small><strong>{view.local.armor}</strong></div>
      </div>
      <div class="hud-card hud-weapon">
        <small>{params.weapons[weaponId]?.name ?? '—'}</small>
        {weaponId !== 0 && <div><strong data-ammo>{magazine}</strong><span class="hud-reserve"> / {reserve}</span></div>}
      </div>
    </div>
  )
}
