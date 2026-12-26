import { Activity, ArrowLeft, Download, Network, Play, Power, RefreshCw, Unplug } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { mapData, params } from '../game/sim'
import { Samples } from '../net/metrics'
import type { Distribution } from '../net/metrics'
import { MistLab } from '../net/mistLab'
import './networkLab.css'

const pollMs = 250
const historySize = 300
const two = (n: number) => String(n).padStart(2, '0')
const label = (i: number) => 'P' + two(i + 1)
const round = (n?: number) => n === undefined ? undefined : Math.round(n * 100) / 100
const ms = (n?: number) => n === undefined ? '—' : n.toFixed(1)
const phases = ['Buy', 'Live', 'Planted', 'Round over', 'Match over']

type Stage = 'Ready' | 'Connecting' | 'Live' | 'Electing host' | 'Rejoining' | 'Stopped' | 'Failed'
const series = [
  ['link', 'Link RTT', 'Mist ping, sampled 4×/s'],
  ['ack', 'Input ACK', 'Input to snapshot, incl. ticks'],
  ['queue', 'Host queue', 'Batch wait before send'],
  ['combat', 'Combat', 'Shot, hit or kill to clients'],
] as const

function summary(d?: Distribution) {
  if (d) return { count: d.count, p50: round(d.p50), p95: round(d.p95), max: round(d.max) }
}

interface Transition { action: 'leave' | 'rejoin'; settledMs: number }

// Raw reports contain IDs, names and possibly error stacks. Only keep explicitly selected fields.
function capture(run: Run, transition?: Transition) {
  const lab = run.lab!
  const report = lab.report()
  if (report.peers.some(p => p.error || p.info?.status === 'error')) throw new Error('Peer failed')
  const host = lab.hostIndex
  const view = host >= 0 ? lab.view(host) : undefined
  const probe = host < 0 ? -1 : report.peers.findIndex(p => p.info?.status === 'client')
  const client = report.peers[probe]?.metrics
  if (probe !== run.probe || host !== run.host) {
    run.links = new Samples()
    run.probe = probe
    run.host = host
  }
  if (client?.linkRttMs !== undefined) run.links.add(client.linkRttMs)
  const sample = {
    elapsedMs: Math.round(performance.now() - run.start),
    transition, tick: view?.header.tick, round: view?.header.roundNo, epoch: view?.header.epoch,
    link: summary(run.links.summary()), ack: summary(client?.ackRttMs),
    queue: summary(report.peers[host]?.metrics?.events.queueMs), combat: summary(report.combatEventMs),
    peers: report.peers.map(({ info, metrics: m }, i) => {
      const migration = m?.migrations.at(-1)
      return {
        role: info?.status, probe: i === probe || undefined,
        tx: m?.payload.sent.bytes, rx: m?.payload.received.bytes,
        acked: m?.inputs.acked, applied: m?.snapshots.applied, missed: m?.snapshots.missed,
        playableMs: round(m?.acquisition.playableMs), detectMs: round(migration?.detectMs),
        recoverMs: round(migration?.recoverMs), convergedMs: round(migration?.convergedMs),
      }
    }),
  }
  return { sample, view }
}

type Reading = ReturnType<typeof capture>
type Sample = Reading['sample']

function download(samples: Sample[]) {
  const data = {
    format: 'echo-pier/mist-lab/1',
    conditions: {
      peers: samples[0].peers.length, device: 'single browser', signaling: 'in-page signed Nostr',
      transport: 'mistlib WebRTC', simulation: 'Mist Yard 3v3 WASM / scripted inputs',
      tickHz: params.tickRate, snapshotHz: params.tickRate / 2, pollMs, targetSampleMs: 1000, maxSamples: historySize,
      timing: 'ms, rolling summaries. Link = sampled Mist RTT, ACK = input to snapshot on probe. Queue = host batch wait. Combat = host to clients.',
      traffic: 'cumulative application bytes per room membership, broadcasts counted once',
    },
    samples,
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
  a.download = 'mist-network.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

class Run {
  readonly frames = document.createElement('div')
  lab?: MistLab
  timer?: number
  deadline?: number
  host = -1
  probe = -1
  links = new Samples()
  readonly cancel = new AbortController()
  starting?: Promise<MistLab>
  start = performance.now()
  left?: number
  busy = false

  async dispose() {
    clearInterval(this.timer)
    clearTimeout(this.deadline)
    // A start that is still running cleans up itself. One that just finished has to be stopped.
    this.cancel.abort()
    try { await (await this.starting)?.stop() } catch { /* It failed or was cancelled, and is already stopped. */ }
    finally { this.frames.remove() }
  }
}

const blueprint = <>
  <defs>
    <pattern id="nl-hatch" width="1.2" height="1.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="1.2" height="1.2" fill="#213746" /><path d="M0 0V1.2" stroke="#385264" stroke-width=".38" />
    </pattern>
  </defs>
  {mapData.solids.map(({ id, min, max }) => <rect key={id} x={min[0]} y={min[2]} width={max[0]-min[0]}
    height={max[2]-min[2]} fill={max[1] >= 3 ? 'url(#nl-hatch)' : '#486576'} stroke="#7490a0" stroke-width=".14" />)}
  {mapData.sites.map(({ id, bounds: [x, x1, z, z1] }) => <g key={id}>
    <rect x={x} y={z} width={x1-x} height={z1-z} fill="#ff58371a" stroke="var(--vermilion)" stroke-width=".2" stroke-dasharray="1 .5" />
    <text x={(x+x1)/2} y={(z+z1)/2+1.3} font-size="4" text-anchor="middle" fill="var(--danger)">{id}</text>
  </g>)}
</>

function Yard({ view }: { view?: GameView }) {
  return <svg class="nl-map" viewBox="-29 -27 58 54" role="img" aria-label="Mist Yard player positions">
    {blueprint}
    {view?.players.map(({ slot, position: [x,,z], flags, yaw }) => {
      const color = flags & layout.playerFlags.def ? 'var(--seafoam)' : 'var(--danger)'
      return <g key={slot} transform={'translate(' + x + ' ' + z + ') rotate(' + (-yaw*360/65536) + ')'}>
        {flags & layout.playerFlags.alive ? <>
          <path d="M0 -3L1 -1H-1Z" fill={color} />
          <circle r="1.05" fill={flags & layout.playerFlags.bot ? 'var(--ink)' : color} stroke="var(--ink)" stroke-width=".55" />
          <circle r=".9" fill="none" stroke={color} stroke-width=".24" />
        </> : <path d="M-1 -1L1 1M-1 1L1 -1" stroke={color} stroke-width=".4" />}
      </g>
    })}
  </svg>
}

function Roster({ sample, count }: { sample?: Sample; count: number }) {
  const peers: Partial<Sample['peers'][number]>[] = sample?.peers ??
    Array.from({ length: count }, (_, i) => ({ role: i ? 'client' : 'host' }))
  const rank = (i: number) => peers[i].role === 'host' ? 0 : peers[i].role === 'client' ? 1 : 2
  const order = peers.map((_, i) => i).sort((a, b) => rank(a) - rank(b))
  const bytes = (n?: number) => n === undefined ? '—' : (n / 1000).toFixed(1)
  return <div class="nl-tree">
    <div class="nl-row nl-units"><span>Room</span><span>TX kB</span><span>RX kB</span></div>
    {order.map(i => {
      const p = peers[i]
      return <div class={'nl-row nl-' + p.role} key={i}>
        <span>{label(i)} <small>{p.role === 'client' && p.probe ? 'probe' : p.role}</small></span>
        <span>{bytes(p.tx)}</span><span>{bytes(p.rx)}</span>
      </div>
    })}
  </div>
}

function Latency({ history, sample }: { history: Sample[]; sample?: Sample }) {
  const probe = sample?.peers.findIndex(p => p.probe) ?? -1
  const end = Math.max(30_000, history.at(-1)?.elapsedMs ?? 0)
  const recent = history.filter(s => s.elapsedMs >= end - 30_000)
  const top = Math.max(10, Math.ceil(Math.max(0, ...recent.flatMap(s => series.map(([key]) => s[key]?.p95 ?? 0))) / 10) * 10)
  return <section class="nl-latency">
    <h2><Activity /> Latency <span>{probe < 0 ? 'No probe' : label(probe) + ' probe'} / ms</span></h2>
    <div class="nl-plot">
      <svg viewBox="0 0 300 60" preserveAspectRatio="none" aria-label="Rolling p95 latency over 30 seconds" role="img">
        {series.map(([key]) => {
          let pen = false
          const d = recent.map(s => {
            const v = s[key]?.p95
            if (v === undefined) { pen = false; return '' }
            const command = pen ? 'L' : 'M'
            pen = true
            return command + ((s.elapsedMs - end + 30000) / 100) + ' ' + (59 - v / top * 58)
          }).join('')
          return <path key={key} d={d} fill="none" stroke={'var(--nl-' + key + ')'} stroke-width="2" vector-effect="non-scaling-stroke" />
        })}
      </svg>
      <span>{top} ms</span><span>0</span><b>P95 / 30 s</b>
    </div>
    <table>
      <thead><tr><th>Measurement</th><th>P50</th><th>P95</th><th>Max</th></tr></thead>
      <tbody>{series.map(([key, name, desc]) => <tr key={key}>
        <th scope="row"><i style={{ background: 'var(--nl-' + key + ')' }} />{name}<small>{desc}</small></th>
        <td>{ms(sample?.[key]?.p50)}</td><td>{ms(sample?.[key]?.p95)}</td><td>{ms(sample?.[key]?.max)}</td>
      </tr>)}</tbody>
    </table>
  </section>
}

export function NetworkLab({ onExit }: { onExit: () => void }) {
  const [count, setCount] = useState(4)
  const [stage, setStage] = useState<Stage>('Ready')
  const [reading, setReading] = useState<Reading>()
  const [notice, setNotice] = useState('')
  const active = useRef<Run>()
  const history = useRef<Sample[]>([])

  function release() {
    const run = active.current
    active.current = undefined
    void run?.dispose()
  }
  useLayoutEffect(() => release, [])

  function stop(message = '') {
    release()
    setStage(message ? 'Failed' : 'Stopped')
    setNotice(message)
  }

  function poll(run: Run, force = false, transition?: Transition) {
    if (active.current !== run) return
    try {
      const next = capture(run, transition)
      const log = history.current
      const previous = log.at(-1)
      if (!previous || force || next.sample.elapsedMs - previous.elapsedMs >= 950) {
        log.push(next.sample)
        if (log.length > historySize) log.shift()
      }
      setReading(next)
    } catch {
      stop('A peer stopped responding. Retry to open a fresh room.')
    }
  }

  async function start() {
    if (active.current) return
    const run = new Run()
    active.current = run
    run.frames.hidden = true
    document.body.append(run.frames)
    history.current = []
    setReading(undefined)
    setStage('Connecting')
    setNotice('Opening private WebRTC links…')
    try {
      run.starting = MistLab.start({ peers: count, container: run.frames, signal: run.cancel.signal })
      run.lab = await run.starting
      // Stopping this run also stops the lab, whichever came first.
      if (active.current !== run) return
      run.start = performance.now()
      setStage('Live')
      setNotice('')
      run.timer = window.setInterval(() => poll(run), pollMs)
      poll(run)
    } catch (error) {
      if (active.current === run) stop((error as Error | undefined)?.name === 'TimeoutError'
        ? 'Connection timed out. Check WebRTC access and retry.'
        : 'Could not open the local room. Check WebRTC support and retry.')
    }
  }

  async function migrate() {
    const run = active.current
    const lab = run?.lab
    if (!run || !lab || run.busy || lab.hostIndex < 0) return
    run.busy = true
    const leaving = run.left === undefined
    const index = run.left ?? lab.hostIndex
    const before = lab.report().peers[lab.hostIndex].info
    setStage(leaving ? 'Electing host' : 'Rejoining')
    setNotice(leaving ? label(index) + ' left. Waiting for a new host…' : 'Restoring the original peer as a client…')
    run.deadline = window.setTimeout(() => stop('The room did not settle. Retry to reconnect all peers.'), 32000)
    try {
      if (leaving) await lab.leave(index)
      else await lab.rejoin(index)
      if (active.current !== run) return
      poll(run, true)
      if (active.current !== run) return
      // Resolves only once all peers share one host, epoch, and roster of IDs, slots and teams.
      const { hostId, epoch } = await lab.settled()
      if (active.current !== run) return
      const moved = hostId !== before?.selfId && epoch > (before?.epoch ?? 0)
      if (lab.hostIndex < 0 || lab.hostIndex === index || (leaving && !moved)) throw new Error('No successor')
      clearTimeout(run.deadline)
      run.left = leaving ? index : undefined
      run.busy = false
      setStage('Live')
      const settledMs = Math.round(lab.report().convergences.at(-1)!.convergedMs)
      const result = leaving ? label(lab.hostIndex) + ' took over.' : label(index) + ' rejoined as a client.'
      setNotice(result + ' Room synced in ' + settledMs + ' ms.')
      poll(run, true, { action: leaving ? 'leave' : 'rejoin', settledMs })
    } catch {
      if (active.current === run) stop('Host transfer interrupted. Retry to reconnect all peers.')
    }
  }

  const run = active.current
  const sample = reading?.sample
  const header = reading?.view?.header
  const seconds = Math.floor((sample?.elapsedMs ?? 0) / 1000)
  const host = sample?.peers.some(p => p.role === 'host')
  const restoring = run?.left !== undefined
  return <main class="nl" aria-label="Mist network benchmark">
    <div class="nl-shell">
      <header>
        <button onClick={() => { release(); onExit() }}><ArrowLeft /> Back</button>
        <b>PROVING GROUND / NETWORK</b>
        <span role="status" class={'nl-state nl-' + stage}>{stage}</span>
        <time>{two(Math.floor(seconds / 60))}:{two(seconds % 60)}</time>
      </header>
      <div class="nl-title">
        <div><h1>Mist network</h1><p>Signed Nostr in this tab · WebRTC · {params.tickRate} Hz WASM match</p></div>
        <div class="nl-controls">
          <div role="group" aria-label="Peer count"><span>Peers</span>
            {[2,3,4,5,6].map(n => <button key={n} disabled={!!run} aria-pressed={count === n} onClick={() => {
              if (n === count) return
              setCount(n)
              setReading(undefined)
              setStage('Ready')
              setNotice('')
              history.current = []
            }}>{n}</button>)}
          </div>
          {run ? <button class="nl-stop" onClick={() => stop()}><Power />{stage === 'Connecting' ? 'Cancel' : 'Stop'}</button>
            : <button class="nl-primary" onClick={start}><Play fill="currentColor" />{stage === 'Failed' ? 'Retry' : 'Start test'}</button>}
        </div>
      </div>
      <div class="nl-main">
        <section class="nl-room">
          <h2><Network /> Room topology <span>{header ? 'Round ' + two(header.roundNo) + ' / ' + phases[header.phase] : '3v3 / Preview'}</span></h2>
          <div class="nl-field">
            <Yard view={reading?.view} />
            <Roster count={count} sample={sample} />
          </div>
          <div class="nl-legend"><b>Mist Yard</b><span>Attack</span><span>Defense</span><span>○ Bot</span><span>Payload only</span></div>
        </section>
        <Latency sample={sample} history={history.current} />
      </div>
      <div class="nl-ops">
        <button onClick={migrate} disabled={stage !== 'Live' || !host} class="nl-transfer">
          {restoring ? <><RefreshCw /> Rejoin peer</> : <><Unplug /> Drop host</>}
        </button>
        <p role="status">{notice || (stage === 'Stopped' ? (sample ? 'Test stopped. Last readings retained.' : 'Test cancelled.')
          : 'Make the host leave to test automatic failover.')}</p>
        <button disabled={!sample} title="Save the latest 300 anonymous samples, about one per second" onClick={() => download(history.current)}><Download /> Export JSON</button>
      </div>
      <footer>Same device only. Scripted players share CPU time. Queue measures waiting, not CPU use. Local timing cannot predict internet ping. No public relay or telemetry.</footer>
    </div>
  </main>
}
