import { ArrowLeft, Play, RotateCcw } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { enemyHex, keyLabel } from '../game/settings'
import type { Settings } from '../game/settings'
import { params } from '../game/sim'
import { points, rankFor, ranks, RUN_SECONDS, stages } from '../lab/rangeDrill'
import type { Mark, Summary } from '../lab/rangeDrill'
import { RangeEngine, restartKey } from '../lab/rangeEngine'
import type { Frame, Mode, Outcome, Pop } from '../lab/rangeEngine'
import { rangeWeapons } from '../lab/rangeRecords'
import type { Records } from '../lab/rangeRecords'
import type { GameRenderer } from '../render/renderer'
import { WeaponProfile } from './combatWeapons'
import { Crosshair } from './Hud'
import './range.css'

const count = (value: number) => value.toLocaleString('en-US')
const percent = (value?: number) => value === undefined ? '–' : Math.round(value * 100) + '%'
const seconds = (value?: number) => value === undefined ? '–' : value.toFixed(2) + ' s'
/** Long enough that a last frantic click cannot throw the results away. */
const SETTLE_MS = 650

export function Range({ graphics, settings, onExit }: { graphics: GameRenderer; settings: Settings; onExit: () => void }) {
  const engine = useRef<RangeEngine>(null)
  const settled = useRef(true)
  const [frame, setFrame] = useState<Frame>()
  const [outcome, setOutcome] = useState<Outcome>()
  const [capture, setCapture] = useState({ pending: false, error: '' })
  const [ready, setReady] = useState(true)
  const [failure, setFailure] = useState('')
  const [, refresh] = useState(0)

  useEffect(() => {
    let left = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (value: boolean) => {
      settled.current = value
      setReady(value)
    }
    void RangeEngine.create(graphics, settings, {
      frame: setFrame, outcome: setOutcome, failed: setFailure,
      changed: () => refresh((n) => n + 1),
      capture: (pending, error) => setCapture({ pending, error }),
      mayStart: () => settled.current,
      mode: (next) => {
        if (next !== 'results') return
        settle(false)
        timer = setTimeout(() => settle(true), SETTLE_MS)
      },
    }).then((created) => {
      if (left) created.dispose()
      else engine.current = created
    }).catch((error: unknown) => { if (!left) setFailure(error instanceof Error ? error.message : String(error)) })
    return () => {
      left = true
      clearTimeout(timer)
      engine.current?.dispose()
      engine.current = null
    }
  }, [graphics, settings])

  const begin = () => void engine.current?.start(true)
  const resume = () => void engine.current?.start(false)
  const select = (weapon: number) => engine.current?.select(weapon)
  const records = engine.current?.records
  const again = restartKey(settings)

  if (failure) return <div class="rg rg-screen">
    <section class="rg-pause" role="alert"><h1>The range stopped</h1><p>{failure}</p>
      <div class="rg-actions"><button type="button" class="rg-primary" onClick={onExit}><ArrowLeft aria-hidden="true" />Back to menu</button></div>
    </section>
  </div>
  if (!frame) return <div class="rg rg-screen"><p class="rg-loading" role="status">Opening the range…</p></div>

  // One source for the whole screen, so a new run never shows the last one's numbers.
  const { mode } = frame
  const start = <Start label="Click to start" hint={again} pending={capture.pending} run={begin} icon={<Play aria-hidden="true" />} />
  return <div class="rg" style={{ '--rg-enemy': enemyHex(settings) }} data-mode={mode}>
    {(mode === 'hold' || mode === 'live' || mode === 'over') && <RangeHud frame={frame} settings={settings} mode={mode} />}
    {mode === 'ready' && records && <div class="rg-screen rg-ready">
      <Callouts frame={frame} />
      <section class="rg-brief" aria-labelledby="rg-title">
        <header>
          <p class="rg-place">Mist Yard, east lane</p>
          <h1 id="rg-title">Live Range</h1>
          <p class="rg-lede">Down as many drones as you can in {RUN_SECONDS} seconds. Match recoil, spread and movement. Nothing shoots back.</p>
        </header>
        <ol class="rg-stages">{stages.map((stage) => <li key={stage.name}>
          <b>{stage.name}</b><span>{stage.brief}</span></li>)}</ol>
        <WeaponPicker records={records} select={select} />
        <p class="rg-rules"><b>{points.shell}</b> per drone, up to <b>+{points.speed}</b> for speed. Each drone in a row adds 10%, up to ×2. A missed round costs {points.miss}.</p>
        <div class="rg-actions">{start}
          <button type="button" onClick={onExit}><ArrowLeft aria-hidden="true" />Exit range</button></div>
        <p class="rg-feedback" role="status">{capture.error}</p>
        <Keys settings={settings} />
      </section>
    </div>}
    {mode === 'paused' && <div class="rg-screen rg-paused">
      <section class="rg-pause" role="dialog" aria-modal="true" aria-label="Paused">
        <h1>Paused</h1>
        <p>{Math.ceil(frame.left)} seconds left, {count(frame.tally.score)} points. Drones in the air were cleared and your streak starts over.</p>
        <div class="rg-actions">
          <Start label="Resume" pending={capture.pending} run={resume} icon={<Play aria-hidden="true" />} />
          <button type="button" disabled={capture.pending} onClick={begin}><RotateCcw aria-hidden="true" />Restart<kbd>{again}</kbd></button>
          <button type="button" onClick={onExit}><ArrowLeft aria-hidden="true" />Exit range</button>
        </div>
        <p class="rg-feedback" role="status">{capture.error}</p>
      </section>
    </div>}
    {mode === 'results' && outcome && records && <Results outcome={outcome} records={records} select={select} onExit={onExit} error={capture.error}
      retry={<Start label="Run it again" hint={again} pending={capture.pending} blocked={!ready} run={begin} icon={<RotateCcw aria-hidden="true" />} />} />}
  </div>
}

function Start({ label, hint, pending, blocked = false, run, icon }: {
  label: string; hint?: string; pending: boolean; blocked?: boolean; run: () => void; icon: ComponentChildren
}) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (!blocked) button.current?.focus({ preventScroll: true }) }, [blocked])
  return <button ref={button} type="button" class="rg-primary" disabled={blocked || pending} onClick={run}>
    {icon}{pending ? 'Taking the mouse…' : label}{hint && <kbd>{hint}</kbd>}
  </button>
}

function Keys({ settings }: { settings: Settings }) {
  const key = (bind: keyof Settings['keys']) => <kbd>{keyLabel(settings.keys[bind])}</kbd>
  return <ul class="rg-keys" aria-label="Controls">
    <li>{key('fire')} Fire</li><li>{key('scope')} Scope</li><li>{key('reload')} Reload</li>
    <li>{key('left')}{key('right')} Strafe</li><li>{key('crouch')} Crouch</li><li><kbd>Esc</kbd> Pause</li>
  </ul>
}

function WeaponPicker({ records, select }: { records: Records; select: (weapon: number) => void }) {
  return <fieldset class="rg-weapons">
    <legend>Weapon</legend>
    {rangeWeapons.map((id) => <label key={id}>
      <input type="radio" name="range-weapon" value={id} checked={records.weapon === id} onChange={() => select(id)} />
      <WeaponProfile id={id} /><b>{params.weapons[id].name}</b>
      <small>{records.best[id] ? 'Best ' + count(records.best[id].score) : 'No best yet'}</small>
    </label>)}
  </fieldset>
}

function Callouts({ frame: { anchors } }: { frame: Frame }) {
  return <div class="rg-callouts" aria-hidden="true">
    {anchors?.core && <p style={{ ...anchors.core }} class="rg-callout-core"><b>Core +{points.core}</b><span>The size of a head</span></p>}
    {anchors?.ring && <p style={{ ...anchors.ring }} class="rg-callout-ring"><b>Ring</b><span>Time until the drone hides again</span></p>}
  </div>
}

function RangeHud({ frame, settings, mode }: { frame: Frame; settings: Settings; mode: Mode }) {
  const { view, tally, left, stage, scoped, fov, now } = frame
  const spread = Math.tan(view.view.spreadRad) * window.innerHeight / (2 * Math.tan(fov * Math.PI / 360))
  const local = view.local
  const pistol = frame.weapon === 1
  const magazine = pistol ? local.magPistol : local.magPrimary
  const total = (params.weapons[frame.weapon] as { magazine?: number }).magazine ?? 30
  const reload = local.reloadLeft ? 1 - local.reloadLeft / (params.weapons[frame.weapon].reloadSec * params.tickRate) : undefined
  const low = magazine <= total / 4
  const elapsed = RUN_SECONDS - left
  const live = mode === 'live'
  return <div class="rg-hud">
    {scoped && <div class="scope" aria-label="Longbow scope"><div class="scope-lines" /></div>}
    {!scoped && mode !== 'over' && <Crosshair settings={settings} gap={settings.dynamicCrosshair ? Math.min(72, 2 + spread) : 4} />}
    {frame.marker && <Marker key={frame.marker.id} pop={frame.marker} />}
    <div class="rg-top">
      <div class="rg-bar">
        <div class="rg-score"><small>Score</small><strong>{count(tally.score)}</strong></div>
        <time class={live && left <= 5 ? 'rg-last' : ''}>{left.toFixed(1)}</time>
        <div class={'rg-streak' + (tally.streak ? ' on' : '')}><small>Streak {tally.streak}</small><strong>×{frame.multiplier.toFixed(1)}</strong></div>
      </div>
      <ol class="rg-track" aria-label={'Stage ' + stages[stage].name}>{stages.map(({ name, from }, i) => {
        const span = (stages[i + 1]?.from ?? RUN_SECONDS) - from
        return <li key={name} class={i === stage ? 'now' : ''}><i style={{ transform: 'scaleX(' + Math.max(0, Math.min(1, (elapsed - from) / span)) + ')' }} />{name}</li>
      })}</ol>
    </div>
    {mode === 'hold' && <div class="rg-count" role="status"><strong key={Math.ceil(frame.hold)}>{frame.resumed ? 'Ready' : Math.ceil(frame.hold)}</strong>
      <span>{frame.resumed ? 'Resuming' : 'Aim for the core'}</span></div>}
    {live && stage > 0 && frame.stageAge < 1.5 && <div class="rg-banner" key={stage}><strong>{stages[stage].name}</strong><span>{stages[stage].brief}</span></div>}
    {live && stage === 0 && frame.stageAge < 0.7 && <div class="rg-banner rg-go"><strong>Go</strong></div>}
    {mode === 'over' && <div class="rg-count rg-over" role="status"><strong>Time</strong><span>{count(tally.score)} points</span></div>}
    {frame.pops.length > 0 && <ol class="rg-pops">{frame.pops.map((pop) => <li key={pop.id} class={'rg-' + pop.kind}
      style={{ opacity: Math.max(0, Math.min(1, (1100 - (now - pop.at)) / 300)) }}>
      <b>{pop.kind === 'escaped' ? 'Escaped' : '+' + pop.points}</b>
      {pop.kind === 'escaped' ? <span>Streak lost</span> : <span>{pop.kind === 'core' ? 'Core' : 'Shell'} <time>{seconds(pop.reaction)}</time></span>}
    </li>)}</ol>}
    <dl class="rg-live-stats">
      <div><dt>Accuracy</dt><dd>{percent(tally.shots ? tally.hits / tally.shots : undefined)}</dd></div>
      <div><dt>Downed</dt><dd>{tally.hits}</dd></div>
      <div><dt>Core</dt><dd>{tally.cores}</dd></div>
    </dl>
    <div class="rg-weapon">
      <WeaponProfile id={frame.weapon} />
      <div class={'rg-ammo' + (low ? ' low' : '')}><strong>{magazine}</strong><span aria-label="Unlimited reserve">∞</span></div>
      <div class={'rg-mag' + (reload === undefined ? low ? ' low' : '' : ' loading')}><i style={{ transform: 'scaleX(' + (reload ?? magazine / total) + ')' }} /></div>
      {(reload !== undefined || low) && <p>{reload !== undefined ? 'Reloading' : <><kbd>{keyLabel(settings.keys.reload)}</kbd> Reload</>}</p>}
    </div>
    <p class="rg-foot"><kbd>{restartKey(settings)}</kbd> Restart <kbd>Esc</kbd> Pause</p>
  </div>
}

function Marker({ pop }: { pop: Pop }) {
  const path = pop.kind === 'core' ? 'M5 5l8 8M35 5l-8 8M5 35l8-8M35 35l-8-8M20-5l5 5-5 5-5-5z' : 'M7 7l7 7M33 7l-7 7M7 33l7-7M33 33l-7-7'
  return <svg class={'rg-marker rg-' + pop.kind} viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <path d={path} stroke="#0a131d" stroke-width="6.5" /><path d={path} stroke="currentColor" stroke-width="3.2" />
  </svg>
}

function Results({ outcome: { summary, weapon, previous, record }, records, select, retry, onExit, error }: {
  outcome: Outcome; records: Records; select: (weapon: number) => void; retry: ComponentChildren; onExit: () => void; error: string
}) {
  const rank = rankFor(summary.score, weapon)
  const gap = previous ? summary.score - previous.score : 0
  return <div class="rg-screen rg-results">
    <section class="rg-sheet" aria-label="Run results">
      <div class="rg-hero">
        <p class={'rg-verdict' + (record ? ' best' : '')}>{record ? 'New personal best' : 'Run complete'}</p>
        <h1><span class="visually-hidden">Score </span>{count(summary.score)}</h1>
        <p class="rg-against">{params.weapons[weapon].name}{!previous ? ', first scored run' : record ? ', up ' + count(gap) + ' on ' + count(previous.score)
          : ', ' + count(-gap) + ' short of your best ' + count(previous.score)}</p>
        <div class="rg-rank">
          <div class="rg-pips" role="img" aria-label={'Rank ' + (rank.index + 1) + ' of ' + ranks.length}>{ranks.map(({ name }, i) => <i key={name} class={i <= rank.index ? 'on' : ''} />)}</div>
          <strong>{rank.name}</strong>
          <span>{rank.next ? count(rank.next.needs) + ' more for ' + rank.next.name : 'Top rank on this lane'}</span>
        </div>
        <div class="rg-actions">{retry}
          <button type="button" onClick={onExit}><ArrowLeft aria-hidden="true" />Exit range</button></div>
        <p class="rg-feedback" role="status">{error}</p>
      </div>
      <div class="rg-detail">
        <dl class="rg-stats">
          <div><dt>Accuracy</dt><dd>{percent(summary.accuracy)}</dd><dd>{summary.hits} of {summary.shots} rounds</dd></div>
          <div><dt>Reaction</dt><dd>{seconds(summary.reaction)}</dd><dd>Median, sight to hit</dd></div>
          <div><dt>Core hits</dt><dd>{percent(summary.coreRate)}</dd><dd>{summary.cores} of {summary.hits} drones</dd></div>
          <div><dt>Best streak</dt><dd>{summary.bestStreak}</dd><dd>{summary.escaped ? summary.escaped + ' escaped' : 'None escaped'}</dd></div>
        </dl>
        <Timing summary={summary} />
        <WeaponPicker records={records} select={select} />
        <p class="rg-rules">One hit downs a drone and spare ammo is unlimited, so these numbers are for the range only.</p>
      </div>
    </section>
  </div>
}

const labels = { core: 'Core', shell: 'Shell', escaped: 'Escaped' } as const

/** When each drone was seen, and how long it lasted. */
function Timing({ summary: { marks, reaction } }: { summary: Summary }) {
  const [picked, setPicked] = useState<number>()
  const [width, height, x0, y0, x1, y1] = [760, 210, 40, 12, 752, 176]
  const top = Math.max(2, Math.ceil(marks.reduce((most, mark) => Math.max(most, mark.reaction), 0)))
  const x = (time: number) => x0 + time / RUN_SECONDS * (x1 - x0)
  const y = (value: number) => y1 - value / top * (y1 - y0)
  const mark = picked === undefined ? undefined : marks[picked]
  const nearest = (event: PointerEvent & { currentTarget: SVGSVGElement }) => {
    const box = event.currentTarget.getBoundingClientRect()
    const at = ((event.clientX - box.left) / box.width * width - x0) / (x1 - x0) * RUN_SECONDS
    let best: number | undefined
    marks.forEach((item, i) => { if (best === undefined || Math.abs(item.at - at) < Math.abs(marks[best].at - at)) best = i })
    setPicked(best)
  }
  const describe = (item: Mark) => labels[item.result] + (item.result === 'escaped' ? ' after ' : ' in ') + seconds(item.reaction)
  if (!marks.length) return <div class="rg-timing"><h2>Time to hit</h2><p class="rg-none">No drones were launched before the run ended.</p></div>
  return <div class="rg-timing">
    <div class="rg-timing-head"><h2>Time to hit</h2>
      <ul aria-label="Legend">{(['core', 'shell', 'escaped'] as const).map((key) => <li key={key}><i class={'rg-key-' + key} />{labels[key]}</li>)}</ul></div>
    <div class="rg-plot">
      <svg viewBox={'0 0 ' + width + ' ' + height} role="img" aria-label={'Time to hit for ' + marks.length + ' drones over the run. The table below has every value.'}
        onPointerMove={nearest} onPointerLeave={() => setPicked(undefined)}>
        {Array.from({ length: top + 1 }, (_, i) => <g key={i}><path class={i ? 'grid' : 'axis'} d={'M' + x0 + ' ' + y(i) + 'H' + x1} />
          <text x={x0 - 8} y={y(i)} text-anchor="end" dominant-baseline="central">{i} s</text></g>)}
        {stages.map(({ name, from }, i) => <g key={name}>{i > 0 && <path class="grid" d={'M' + x(from) + ' ' + y0 + 'V' + (y1 + 6)} />}
          <text x={x(from) + (i ? 6 : 0)} y={height - 12}>{name}</text></g>)}
        <text x={x1} y={height - 12} text-anchor="end">{RUN_SECONDS} s</text>
        {marks.map((item, i) => {
          const at = x(item.at), cap = y(item.reaction)
          return <g key={i} class={'mark ' + item.result + (picked === i ? ' picked' : '')}>{item.result === 'escaped'
            ? <path d={'M' + (at - 5) + ' ' + (cap - 5) + 'l10 10m0-10l-10 10'} />
            : <path d={'M' + (at - 4) + ' ' + y1 + 'V' + Math.min(y1, cap + 4) + 'q0-4 4-4t4 4V' + y1 + 'z'} />}</g>
        })}
        {reaction !== undefined && <path class="median" d={'M' + x0 + ' ' + y(reaction) + 'H' + x1} />}
      </svg>
      {mark && <div class="rg-tip" style={{ left: Math.max(14, Math.min(86, x(mark.at) / width * 100)) + '%' }}>
        <b>{describe(mark)}</b><span>Seen at {mark.at.toFixed(1)} s</span></div>}
    </div>
    <div class="rg-timing-foot"><span><i class="rg-key-median" />Median {seconds(reaction)}</span>
      <details><summary>Show as table</summary>
        <div><table><thead><tr><th scope="col">Seen at</th><th scope="col">Result</th><th scope="col">Time</th></tr></thead>
          <tbody>{marks.map((item, i) => <tr key={i}><td>{item.at.toFixed(1)} s</td><td>{labels[item.result]}</td><td>{seconds(item.reaction)}</td></tr>)}</tbody></table></div>
      </details></div>
  </div>
}
