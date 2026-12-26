import { useState } from 'preact/hooks'
import { BookOpen, CloudFog, Fingerprint, Radar, Volume2 } from 'lucide-preact'
import { keyLabel } from '../game/settings'
import type { Settings } from '../game/settings'
import { mapData, params } from '../game/sim'
import type { GameView, Vec3 } from '../game/layout'
import { layout, shutterState } from '../game/layout'

/** Both the briefing and observer map are generated from the exact collision file. */
export function YardPlan({ view, route, contacts = [] }: {
  view?: GameView; route?: string; contacts?: readonly Vec3[]
}) {
  const [x1, x2, z1, z2] = mapData.bounds
  return <svg viewBox={x1 + ' ' + z1 + ' ' + (x2 - x1) + ' ' + (z2 - z1)} role="img" aria-label="Mist Yard site map" class="yard-plan">
    <rect x={x1} y={z1} width={x2 - x1} height={z2 - z1} fill="#132532" />
    {mapData.solids.map(({ id, min: a, max: b }) =>
      <rect key={id} x={a[0]} y={a[2]} width={b[0] - a[0]} height={b[2] - a[2]}
        fill={b[1] > 3 ? '#456072' : '#2a455a'} stroke="#a6bdc8" stroke-opacity="0.37" stroke-width={0.13} />)}
    {mapData.shutters?.map(({ id, min, max }, i) => {
      const state = shutterState(view?.header.flags ?? 0, i)
      return <rect key={'panel-' + id} x={min[0]} y={min[2]} width={max[0] - min[0]} height={max[2] - min[2]}
        fill={state === 2 ? '#132532' : state === 1 ? '#ff7542' : '#ffd042'} stroke="#ffe293" stroke-width=".14" />
    })}
    {mapData.sites.map(({ id, bounds: [x, xx, z, zz] }) => <g key={id}>
      <rect x={x} y={z} width={xx - x} height={zz - z} fill="#ff9c52" fill-opacity={route === id ? 0.52 : 0.16} stroke="#ffc47c" stroke-width={0.22}/>
      <text text-anchor="middle" dominant-baseline="central" font-weight={900} font-size={view ? 3 : 4}
        x={(x + xx) / 2} y={(z + zz) / 2} fill="#ffd080">{id}</text>
    </g>)}
    {route && <>
      <path d={route === 'A' ? 'M0 21H24.6V-6L21-10V-13' : 'M0 21H-20V-5L-21-10V-13'} fill="none"
        stroke="#56f2d2" stroke-linejoin="round" stroke-dasharray="1 0.6" stroke-width=".33" />
      <g font-size="1.65" text-anchor="middle" font-weight="bold"><text y={20.1} fill="#56f2d2">ATTACK</text>
        <text y={-21} fill="#ff7759">DEFENSE</text></g>
    </>}
    {view?.players.map(p => p.hp > 0 && <g key={p.slot} transform={'translate(' + p.position[0] + ' ' + p.position[2] + ') rotate(' + (-p.yaw * 360 / 65536) + ')'}>
      <path d="M0 -1.7L0.7 -0.6H-0.7Z" fill="#fff" />
      <circle r={0.86} fill={p.flags & layout.playerFlags.def ? '#ff6a49' : '#56f2d2'} stroke="#08131c" stroke-width=".18" />
    </g>)}
    {contacts.map(([x, , z], i) => <circle key={i} cx={x} cy={z} r={1.6} fill="none" stroke="#ff8a67" stroke-width=".28" />)}
    {view && view.header.bombState === layout.bombState.planted && <circle cx={view.header.bombPosition[0]}
      cy={view.header.bombPosition[2]} r={1.7} fill="none" stroke="#ffc247" stroke-width=".45" />}
  </svg>
}

export function FieldGuide({ settings }: { settings: Settings }) {
  const [site, setSite] = useState('A')
  const key = (action: keyof Settings['keys']) => <kbd>{keyLabel(settings.keys[action])}</kbd>
  return <div class="tc-guide-layout">
    <div>
      <span class="tc-eyebrow"><BookOpen />FIELD GUIDE</span>
      <h2>Mist Yard</h2>
      <p>Three per side. First to {params.round.winsRequired} rounds wins. Swap sides after round {params.round.sideSwapAfter}.</p>
      <p><b>Attack</b> Escort the carrier to A or B. Hold {key('use')} for {params.bomb.plantSec}s to plant. Guard the charge for {params.bomb.bombSec}s.</p>
      <p><b>Defense</b> Stop the plant for {params.round.liveSec}s or hold {key('use')} at the charge for {params.bomb.defuseSec}s to disable it. A planted charge stays live after the last attacker falls.</p>
      <p class="tc-guide-tip"><Volume2 />Footsteps and shots leave echoes. Hold {key('walk')} to move quietly.</p>
      <ul class="tc-gear-list">
        <li><Radar />{key('scan')}<span><b>Pulse Scan</b> Three sweeps detect runners and gunfire. Slow down to evade them.</span></li>
        <li><CloudFog />{key('veil')}<span><b>Veil</b> Smoke blocks sight for six seconds. Bullets pass through.</span></li>
        <li><Fingerprint />{key('anchor')}<span><b>Anchor</b> Place a motion sensor. Sneak past enemy sensors or shoot them.</span></li>
      </ul>
      <p class="tc-note">One charge of each device per round. Aim down to throw closer.</p>
    </div>
    <aside>
      <div class="tc-routes">{['A', 'B'].map(id => <button key={id} onClick={() => setSite(id)} aria-pressed={site === id}>
        {id === 'A' ? 'A · Long' : 'B · Tunnel'}
      </button>)}</div>
      <YardPlan route={site} />
      <p class="tc-breach-tip"><b>Yellow shutters</b> Shoot twice at A Gate or North Arch. Both sides can fire through the opening or throw devices through it.</p>
      <div class="tc-bindings">{(['forward', 'left', 'back', 'right'] as const).map(key)} Move <span />{key('fire')} Shoot
        <span />{key('scope')} Scope <span />{key('reload')} Reload <span />{key('inspect')} Hold to inspect <span />{key('buy')} Buy <span />{key('scoreboard')} Score <span />Esc Menu</div>
    </aside>
  </div>
}
