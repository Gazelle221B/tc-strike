import { Activity, ArrowLeft, Check, Cpu, Download, Layers3, Play, RotateCcw, X } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { params } from '../game/sim'
import type { Vec3 } from '../game/layout'
import type { Settings } from '../game/settings'
import type { GameRenderer } from '../render/renderer'
import { actorAim, advance, benchSeed, botMatch, emptyShots } from '../lab/arena'
import { clampWorkerCount, CPU_BENCHMARK_SEED, CPU_DEFAULT_TICKS_PER_WORKER, CPU_DEFAULT_WARMUP_TICKS,
  CPU_HASH_SAMPLE_STRIDE, CPU_SNAPSHOT_STRIDE, formatStateHash, runCpuBenchmark } from '../lab/cpu'
import type { CpuReport } from '../lab/cpu'
import { flight, measuredFrames, renderBenchmark, route } from '../lab/graphics'
import type { GraphicsReport, Method, RenderProgress } from '../lab/graphics'
import { distribution, downloadReport } from '../lab/timing'
import { YardPlan } from './FieldGuide'
import './benchmark.css'

const digits = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const fmt = (n: number) => digits.format(n)
const labels = { mesh: 'Mesh', sdf: 'SDF ray march' }
const maxWorkers = clampWorkerCount(Infinity)
const workerChoices = Array.from({ length: maxWorkers }, (_, i) => i + 1)
type Kind = 'graphics' | 'compute'
type Report = { date: string } & ({ kind: 'graphics'; result: GraphicsReport } | { kind: 'compute'; result: CpuReport })

function Trace({ samples, cap = 50 }: { samples: number[]; cap?: number }) {
  const x = (n: number) => n * 600 / Math.max(1, samples.length - 1)
  const y = (n: number) => 98 - Math.min(1, n / cap) * 96
  const points = samples.map((n, i) => x(i).toFixed(2) + ',' + y(n).toFixed(2)).join(' ')
  return <svg class="bm-trace" viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
    {route.slice(1).map((name, i) => <line key={name} x1={150 * (i + 1)} x2={150 * (i + 1)} y1="0" y2="100" stroke="#fff3" />)}
    {[1000 / 60, 1000 / 30].map(ms => <line key={ms} x1="0" x2="600" y1={y(ms)} y2={y(ms)} stroke="#fff4" stroke-dasharray="4 4" />)}
    {samples.length > 0 && <>
      <polygon points={'0,100 ' + points + ' 600,100'} fill="currentColor" opacity=".12" />
      <polyline points={points} stroke="currentColor" stroke-width="1.75" vector-effect="non-scaling-stroke" fill="none" />
    </>}
  </svg>
}

function RenderResults({ result }: { result: GraphicsReport }) {
  const v = result.viewport
  const cap = Math.max(50, ...result.passes.map(p => p.delivery.worst))
  return <section class="bm-results">
    <div class="bm-caption">
      <h2>Frame delivery</h2>
      <span>{v.backend} · {v.width} × {v.height} · {result.measuredFrames} frames / pass</span>
    </div>
    {result.passes.map(p => <article key={p.method} data-mode={p.method}>
      <div class="bm-name"><b>{labels[p.method]}</b><strong>{p.delivery.fps.toFixed(1)} <small>FPS</small></strong></div>
      <div class="bm-graph">
        <Trace samples={p.framesMs} cap={cap} />
        <div>{route.map(r => <span key={r}>{r}</span>)}</div>
      </div>
      <dl>
        <div><dt>Frame p50</dt><dd>{p.delivery.p50.toFixed(1)} ms</dd></div>
        <div><dt>Frame p95</dt><dd>{p.delivery.p95.toFixed(1)} ms</dd></div>
        <div><dt>Frame p99</dt><dd>{p.delivery.p99.toFixed(1)} ms</dd></div>
        <div><dt>GPU p50</dt><dd>{p.gpu ? p.gpu.p50.toFixed(2) + ' ms' : 'N/A'}</dd></div>
        <div><dt>Submit p50</dt><dd>{p.submit.p50.toFixed(2)} ms</dd></div>
        <div><dt>Draws / frame</dt><dd>{p.averageDrawCalls.toFixed(1)}</dd></div>
      </dl>
    </article>)}
    {result.sameSimulation === true && <b class="bm-match"><Check /> Same simulation · {result.passes[0].finalHash}</b>}
    {result.sameSimulation === false && <b class="bm-error">Simulation mismatch. Discard this comparison and rerun.</b>}
    <p>The plots share a 0–{cap.toFixed(1)} ms scale. Dashed lines mark 16.7 and 33.3 ms. Frame times include display limits.
      {' '}{result.passes.some(p => p.gpu) ? 'GPU time samples WebGPU render passes.' : 'GPU timestamps unavailable.'}
      {' '}Submit measures work on the main thread.</p>
  </section>
}

function CpuResults({ result: r }: { result: CpuReport }) {
  return <section class="bm-results bm-cpu-result">
    <div class="bm-caption"><h2>Simulation throughput</h2><span>Rust / WASM · {r.workers} {r.workers === 1 ? 'worker' : 'workers'}</span></div>
    <article><div class="bm-name"><strong>{fmt(r.ticksPerSecond)}</strong><b>Ticks / second</b></div>
      <dl>
        <div><dt>Ticks processed</dt><dd>{fmt(r.ticks)}</dd></div>
        <div><dt>Wall time</dt><dd>{(r.durationMs / 1000).toFixed(2)} s</dd></div>
        <div><dt>Real time ×</dt><dd>{fmt(r.realtimeMultiple)}×</dd></div>
        <div><dt>Game events</dt><dd>{fmt(r.events)}</dd></div>
        <div><dt>Snapshot data</dt><dd>{(r.snapshotBytes / 1048576).toFixed(1)} MiB</dd></div>
        <div><dt>Rules hash</dt><dd>{formatStateHash(r.contentHash)}</dd></div>
      </dl>
    </article>
    <div class="bm-hashes">{r.hashes.map((value, i) => <span key={i}>{i === r.workers ? 'REPLAY' : 'W' + (i + 1)} <b>{value}</b></span>)}</div>
    <b class={r.deterministic ? 'bm-match' : 'bm-error'}>{r.deterministic ? <><Check /> All checkpoints and replay agree</> : 'Simulation mismatch. Compare the exported hashes.'}</b>
    <p>Real time × divides total throughput by {params.tickRate} Hz. The test runs equal seeded workloads with 32 Hz snapshots.
      Warm-up and independent replay are outside the timer.</p>
  </section>
}

export function Benchmark({ kind, graphics, settings, onExit }: {
  kind: Kind; graphics: GameRenderer; settings: Settings; onExit: () => void
}) {
  const gpu = kind === 'graphics'
  const reduced = graphics.stats.reduced
  const [workers, setWorkers] = useState(clampWorkerCount(4))
  const [first, setFirst] = useState<Method>(reduced ? 'mesh' : 'sdf')
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<Report>()
  const [progress, setProgress] = useState(0)
  const [live, setLive] = useState<RenderProgress>()
  const [message, setMessage] = useState('')
  const controller = useRef<AbortController>()
  const primary = useRef<HTMLButtonElement>(null)
  const idle = !running && !report
  const cancel = (reason = 'Run cancelled.') => controller.current?.abort(new Error(reason))
  useLayoutEffect(() => {
    return () => { cancel(); controller.current = undefined; graphics.resetScene() }
  }, [graphics])
  useEffect(() => {
    if (!running) primary.current?.focus({ preventScroll: true })
    const escape = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.repeat) return
      e.preventDefault()
      if (controller.current) cancel()
      else onExit()
    }
    const hide = () => { if (document.hidden) cancel('Tab hidden. Keep this tab visible while measuring.') }
    const resize = () => { if (gpu) cancel('Viewport changed. Restart at this size for a consistent run.') }
    window.addEventListener('keydown', escape)
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [onExit, gpu, running])
  useEffect(() => {
    if (!gpu || !idle) return
    let active = true
    const preview = async () => {
      const sim = await botMatch(benchSeed)
      try {
        if (!active || controller.current) return
        graphics.resetScene()
        advance(sim, params.round.buySec * params.tickRate + 341)
        const view = sim.readView(0, 1)
        const { camera, fields } = flight(203, reduced)
        const los = (a: Vec3, b: Vec3) => sim.game.los(...a, ...b)
        graphics.draw(view, actorAim(view), [], [], 3200, los, emptyShots, { camera, broadcast: true,
          extraFields: fields, volumetric: first === 'sdf' })
      } finally { sim.game.free() }
    }
    const refresh = () => void preview().catch(() => { if (active) setMessage('Unable to draw preview.') })
    refresh()
    window.addEventListener('resize', refresh)
    return () => { active = false; window.removeEventListener('resize', refresh) }
  }, [idle, gpu, first, reduced, graphics])

  const run = async () => {
    if (controller.current) return
    const task = controller.current = new AbortController()
    setMessage('')
    setReport(undefined)
    setRunning(true)
    setProgress(0)
    setLive(undefined)
    try {
      const date = new Date().toISOString()
      const next: Report = gpu
        ? { kind: 'graphics', date, result: await renderBenchmark(graphics, first, task.signal, setLive) }
        : { kind: 'compute', date, result: await runCpuBenchmark(workers, task.signal, setProgress, { timeoutMs: 180000 }) }
      if (!task.signal.aborted) setReport(next)
    } catch (e) {
      if (controller.current === task) setMessage(task.signal.reason?.message || (e instanceof Error ? e.message : 'Test interrupted.'))
    } finally {
      if (controller.current === task) {
        graphics.resetScene()
        controller.current = undefined
        setRunning(false)
      }
    }
  }
  const save = () => {
    if (!report) return
    const setup = gpu ? { renderScale: settings.renderScale, shadows: settings.shadows, pixelRatio: devicePixelRatio }
      : { seed: CPU_BENCHMARK_SEED, ticksPerWorker: CPU_DEFAULT_TICKS_PER_WORKER, warmupTicks: CPU_DEFAULT_WARMUP_TICKS,
        snapshotStride: CPU_SNAPSHOT_STRIDE, hashStride: CPU_HASH_SAMPLE_STRIDE, hardwareConcurrency: navigator.hardwareConcurrency }
    downloadReport(kind, { game: 'ECHO PIER', version: 1, tickRate: params.tickRate, ...report, setup })
  }
  const fraction = gpu ? live?.fraction ?? 0 : progress
  const current = live && distribution(live.recent)
  const title = gpu ? 'Rendering' : 'Simulation'
  return <section class={'bm ' + (gpu ? 'bm-gpu' : 'bm-cpu') + (running ? ' bm-running' : report ? ' bm-done' : ' bm-ready')}
    aria-label={title + ' benchmark'}>
    <div class="bm-shell">
      <header><button onClick={onExit}><ArrowLeft /> Back</button><b>{gpu ? <Layers3 /> : <Cpu />} {title}</b>
        <span>{gpu ? graphics.backend : 'WebAssembly'} / {params.tickRate} Hz</span></header>
      {idle && <section class="bm-brief">
        <strong class="bm-kicker">PROVING GROUND / {gpu ? '01' : '02'}</strong>
        <h1>{gpu ? <>Field<br />rendering</> : <>Parallel<br />simulation</>}</h1>
        <p>{gpu ? (reduced ? 'Reduced motion is on. The test uses fixed views and mesh effects only.'
          : 'Compare two ways of drawing the same smoke, scans and echoes. Both runs follow one six-bot match through four views of Mist Yard.')
          : 'Run the same 3v3 match in parallel. A separate replay checks the state at each checkpoint and compares every worker’s result.'}</p>
        {gpu ? <>
          {!reduced && <fieldset><legend>Preview and first pass</legend>
            {(['sdf', 'mesh'] as const).map(m => <button key={m} aria-pressed={m === first} onClick={() => setFirst(m)}>{labels[m]}</button>)}</fieldset>}
          <small>{measuredFrames} frames per pass · {reduced ? 'One pass' : 'Two passes'} · Warm-up excluded</small>
        </> : <>
          <fieldset><legend>Workers</legend>{workerChoices.map(n => <button key={n} aria-pressed={n === workers}
            onClick={() => setWorkers(n)}>{n}</button>)}</fieldset>
          <small>{fmt(CPU_DEFAULT_TICKS_PER_WORKER)} ticks per worker · 32 Hz snapshots</small>
        </>}
        <button ref={primary} class="bm-primary" onClick={run}><Play fill="currentColor" /> Start test</button>
        <small>Keep the tab visible. Results stay on this device.</small>
        {message && <p role="status" class="bm-error">{message}</p>}
      </section>}
      {!gpu && !report && <div class="bm-model" aria-hidden="true"><YardPlan route="A" />
        <span><Cpu /> {workers} × MIST YARD</span></div>}
      {gpu && idle && <span class="bm-sample"><i /> {labels[first]} · East long</span>}
      {running && <section class="bm-progress">
        <div class="bm-run-caption">
          <div><span>{gpu ? live ? 'Pass ' + live.pass + ' / ' + live.total + ' · ' + labels[live.method] : 'Preparing pass' : workers + ' × WASM'}</span>
            <strong>{gpu ? live?.place || 'Preparing' : progress < .05 ? 'Warming up' : progress < .85 ? 'Running matches' : 'Checking replay'}</strong></div>
          {gpu && live && current && <div class="bm-running-plot"><Trace samples={live.recent} /><b>{current.count ? current.fps.toFixed(0) + ' FPS' : '—'}</b></div>}
          <b>{Math.floor(fraction * 100)}%</b><button onClick={() => cancel()}><X /> Cancel</button>
        </div><progress max="1" value={fraction} aria-label="Test progress" />
      </section>}
      {report && <div class="bm-report">
        {report.kind === 'graphics' ? <RenderResults result={report.result} /> : <CpuResults result={report.result} />}
        <footer><button class="bm-primary" ref={primary} onClick={save}><Download /> Export JSON</button>
          <button onClick={run}><RotateCcw /> Run again</button><button onClick={() => setReport(undefined)}><Activity /> Setup</button></footer>
      </div>}
    </div>
  </section>
}
