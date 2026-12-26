import { ArrowLeft, ArrowRight, Bomb, CheckCheck, Crosshair, Download, FileUp, Pause, Play, RotateCcw, ShieldCheck, StepBack, StepForward, Target } from 'lucide-preact'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { layout } from '../game/layout'
import { createReceipt, exportReceipt, importReceipt, LedgerError, maxReceiptBytes, receiptFileName } from '../game/ledger'
import type { MatchSummary, ReceiptFile, ReceiptPlayer } from '../game/ledger'
import type { Reel } from '../game/reel'
import { mapData } from '../game/sim'
import { Medal } from './Highlights'
import './results.css'

interface ResultsProps {
  match?: { summary: MatchSummary; reel?: Reel }
  contentHash: number
  onLobby: () => void
  onRematch?: () => void
  onReplay: (frame: { reel: Reel; ms: number; previousMs: number; slot: number } | null) => void
}

const { eventKind, reason } = layout
const outcomes: Record<number, string> = {
  [reason.elimination]: 'Elimination', [reason.time]: 'Timeout',
  [reason.explosion]: 'Detonation', [reason.defuse]: 'Defusal',
}
const side = (team: number) => team === layout.team.def ? 'DEF' : 'ATK'
const ratio = (p: ReceiptPlayer) => p.kills / Math.max(1, p.deaths)
const two = (n: number) => String(n).padStart(2, '0')
const seconds = (ms: number) => (ms / 1000).toFixed(1) + ' s'
const shortHash = (hash: string) => hash.slice(0, 8) + '…' + hash.slice(-6)

function Score({ summary, reel, imported, watch }: {
  summary: MatchSummary; reel?: Reel; imported: boolean; watch?: (slot: number) => void
}) {
  const { players, localSlot, result } = summary
  const local = players.find(p => p.slot === localSlot)!
  const broadcast = players.every(p => p.bot)
  const viewpoint = imported || broadcast ? 'POV' : 'YOU'
  const first = broadcast ? layout.team.atk : local.team
  const won = local.team === result.winner
  const points = [result.scoreAtk, result.scoreDef]
  const ordered = [...players].sort((a, b) => ratio(b) - ratio(a) || b.kills - a.kills || a.deaths - b.deaths || a.slot - b.slot)
  const rank = (player: ReceiptPlayer) => ordered.findIndex(p => ratio(player) === ratio(p)) + 1
  const finish = reel?.frames.at(-1)?.view.header
  const outcome = finish && outcomes[finish.reason]
  return <div class="rs-score">
    <section class={'rs-hero' + (won || broadcast ? '' : ' rs-loss')}>
      <div class="rs-kicker"><b>{broadcast ? 'SHOWMATCH' : won ? 'WIN' : 'LOSS'}</b> {imported ? 'RECORDED POV' : 'FINAL'} / {result.rounds} ROUNDS</div>
      <h1>{broadcast ? side(result.winner) + ' WIN' : won ? 'VICTORY' : 'DEFEAT'}</h1>
      <div class="rs-points">
        <div><strong>{two(points[first])}</strong>{broadcast ? 'Attack' : 'Allies · ' + side(first)}</div>
        <i aria-hidden="true" />
        <div><strong>{two(points[1 - first])}</strong>{broadcast ? 'Defense' : 'Rivals · ' + side(1 - first)}</div>
      </div>
      <div class="rs-outcome"><Crosshair size="1.15em" /> Final round · {side(result.winner)} win{outcome && ' · ' + outcome}</div>
    </section>
    <section class="rs-ranking" aria-label="Match statistics">
      <div class="rs-caption">
        <h2>Scoreboard</h2>
        <span>{viewpoint} <b>#{rank(local)}</b> {local.kills} K / {local.deaths} D</span>
      </div>
      <table>
        <thead><tr><th>#</th><th>Player</th><th>Side</th><th>K</th><th>D</th>
          <th title="Kills per death, or total kills if undefeated">K/D ↓</th></tr></thead>
        <tbody>{ordered.map(p => <tr key={p.slot} class={p === local ? 'rs-local' : ''}>
          <td>{two(rank(p))}</td>
          <th scope="row"><div>{watch ? <button class="rs-pov" onClick={() => watch(p.slot)}
            title={p.name + ' · Watch POV'} aria-label={p.name + ' · Watch POV'}>
            <Play aria-hidden="true" /><bdi>{p.name}</bdi></button> : <bdi title={p.name}>{p.name}</bdi>}
            {p === local ? <small>{viewpoint}</small> : p.bot && <small>BOT</small>}</div></th>
          <td class={p.team === first ? 'rs-ally' : 'rs-enemy'}>{side(p.team)}</td>
          <td>{p.kills}</td><td>{p.deaths}</td><td>{ratio(p).toFixed(2)}</td>
        </tr>)}</tbody>
      </table>
    </section>
  </div>
}

// Choose once per sample so a seek and normal playback cut to the same camera.
function direct(reel: Reel) {
  const action = reel.events.filter(({ event: e }) => e.kind === eventKind.kill ||
    e.kind === eventKind.planted || e.kind === eventKind.defused)
  let slot = reel.frames[0].view.header.localSlot
  let next = 0
  return reel.frames.map(({ atMs, view }) => {
    while (action[next]?.atMs < atMs) next++
    const upcoming = action[next]
    const alive = view.players.filter(p => p.flags & layout.playerFlags.alive)
    const lead = upcoming && upcoming.atMs - atMs <= 1600 && alive.find(p => p.slot === upcoming.event.slotA)
    if (lead) slot = lead.slot
    else if (!alive.some(p => p.slot === slot)) slot = alive[0]?.slot ?? view.players[0]?.slot ?? view.header.localSlot
    return { atMs, slot }
  })
}

/** Build a small, clickable play index from the same signed events used for playback. */
function indexMoments(reel: Reel, players: ReceiptPlayer[]) {
  const entries: { at: number; slot: number; label: string; rank: number; victim?: string; head?: boolean }[] = []
  const dead = new Set<number>()
  const streak = new Map<number, number>()
  for (const { atMs: at, event: e } of reel.events) {
    if (e.kind !== eventKind.kill && e.kind !== eventKind.planted && e.kind !== eventKind.defused) continue
    const source = players.find(p => p.slot === e.slotA)
    if (!source) continue
    const slot = source.slot
    if (e.kind === eventKind.kill) {
      const victim = players.find(p => p.slot === e.slotB)
      if (!victim || victim.team === source.team || dead.has(victim.slot)) continue
      dead.add(victim.slot)
      const rank = (streak.get(slot) ?? 0) + 1
      streak.set(slot, rank)
      const head = !!(e.arg & 128)
      entries.push({ at, slot, head, rank, victim: victim.name, label: source.name +
        (head ? ' · Headshot on ' : ' · Eliminated ') + victim.name })
    } else {
      const label = source.name + (e.kind === eventKind.planted ? ' · Plant' : ' · Defuse')
      entries.push({ at, slot, rank: 0, label })
    }
    if (entries.length >= layout.maxSlots + 2) break
  }
  return entries
}

function Replay({ reel, summary, initialSlot, onReplay, close }: {
  reel: Reel; summary: MatchSummary; initialSlot: number; onReplay: ResultsProps['onReplay']; close: () => void
}) {
  const { durationMs } = reel
  const cuts = useMemo(() => direct(reel), [reel])
  const moments = useMemo(() => indexMoments(reel, summary.players), [reel, summary])
  const [manual, setManual] = useState(initialSlot)
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(true)
  const [time, setTime] = useState(0)
  const position = useRef(0)
  const clock = useRef(0)
  const panel = useRef<HTMLElement>(null)
  const camera = (ms: number, choice = manual) => choice < 0 ? cuts.findLast(c => c.atMs <= ms)!.slot : choice
  const slot = camera(time)
  const focus = reel.frames.findLast(f => f.atMs <= time)?.view.players.find(p => p.slot === slot)
  const recent = moments.findLast(m => m.at <= time && time - m.at < 1520 && m.slot === slot)
  const draw = (ms: number, since: number, choice = manual) => {
    position.current = ms
    onReplay({ reel, ms, previousMs: since, slot: camera(ms, choice) })
    setTime(ms)
    if (ms >= durationMs) setPlaying(false)
  }
  const seek = (ms: number, choice = manual) => {
    clock.current = performance.now()
    const target = Math.max(0, Math.min(ms, durationMs))
    draw(target, target, choice)
  }
  const toggle = () => {
    if (position.current >= durationMs) draw(0, -1)
    setPlaying(!playing)
  }
  const drawFrame = useRef(draw)
  drawFrame.current = draw
  useLayoutEffect(() => {
    panel.current?.focus()
    drawFrame.current(0, -1)
    const hide = () => { if (document.hidden) setPlaying(false) }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])
  useLayoutEffect(() => {
    if (!playing) return
    clock.current = performance.now()
    let id: number
    const advance = (now: number) => {
      const elapsed = Math.max(0, now - clock.current)
      clock.current = Math.max(clock.current, now)
      const ms = Math.min(durationMs, position.current + elapsed * speed)
      drawFrame.current(ms, position.current)
      if (ms < durationMs) id = requestAnimationFrame(advance)
    }
    id = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(id)
  }, [playing, speed, durationMs])

  const label = playing ? 'Pause' : time >= durationMs ? 'Play again' : 'Play'
  const Icon = playing ? Pause : time >= durationMs ? RotateCcw : Play
  return <section ref={panel} tabIndex={-1} class="rs rs-player" aria-label="Replay" onKeyDown={e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return
    if (e.key === 'Escape') close()
    else if (e.target instanceof HTMLSelectElement) return
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') seek(position.current + (e.key === 'ArrowLeft' ? -1000 : 1000))
    else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) { if (!e.repeat) toggle() }
    else return
    e.preventDefault()
    e.stopPropagation()
  }}>
    {focus && focus.hp > 0 && (focus.flags & layout.playerFlags.scoped
      ? <div class="scope" aria-label="Longbow scope"><div class="scope-lines" /></div> : <i class="ep-aimdot" />)}
    {recent?.victim && <Medal key={recent.at} name={recent.victim} head={!!recent.head} rank={recent.rank} />}
    <div class="rs-watch">
      <div><b>REPLAY</b><bdi>{summary.players.find(p => p.slot === slot)?.name ?? 'Operator ' + (slot + 1)}</bdi></div>
      <button onClick={close} title="Esc"><ArrowLeft /> Results</button>
    </div>
    <div class="rs-transport">
      {moments.length > 0 && <nav class="rs-moments" aria-label="Key plays">
        <b>Key plays</b>
        {moments.map((m, i) => {
          const Glyph = m.head ? Target : m.victim ? Crosshair : Bomb
          const title = seconds(m.at) + ' · ' + m.label
          return <button key={i} title={title} aria-label={title} data-kind={m.head ? 'head' : m.victim ? 'kill' : 'objective'}
            aria-current={recent === m ? 'step' : undefined} onClick={() => {
              setManual(m.slot)
              seek(m.at - 1350, m.slot)
              setPlaying(true)
            }}><Glyph /><span>{seconds(m.at)}</span></button>
        })}
      </nav>}
      <div class="rs-timeline">
        {durationMs > 0 && moments.map((m, i) =>
          <i key={i} data-kind={m.head ? 'head' : m.victim ? 'kill' : 'objective'} style={{ left: (100 * m.at / durationMs) + '%' }} />)}
        <input type="range" min="0" max={durationMs} step="any" value={time} aria-label="Timeline" aria-valuetext={seconds(time)}
          onInput={e => seek(e.currentTarget.valueAsNumber)} />
      </div>
      <div class="rs-controls">
        <button class="rs-primary" onClick={toggle} aria-label={label} title={label + ' (Space)'}><Icon /></button>
        <button onClick={() => seek(time - 1000)} aria-label="Back 1s" title="Back 1s (←)"><StepBack /></button>
        <button onClick={() => seek(time + 1000)} aria-label="Forward 1s" title="Forward 1s (→)"><StepForward /></button>
        <span>{seconds(time)} / {seconds(durationMs)}</span>
        <select aria-label="Playback speed" value={speed} onChange={e => setSpeed(Number(e.currentTarget.value))}>
          {[0.25, 0.5, 1, 1.5, 2].map(n => <option key={n} value={n}>{n}×</option>)}
        </select>
        <select aria-label="Camera" value={manual} onChange={e => {
          const choice = Number(e.currentTarget.value)
          setManual(choice)
          seek(position.current, choice)
        }}>
          <option value="-1">Auto director</option>
          {summary.players.map(p => <option key={p.slot} value={p.slot}>{side(p.team)} · {p.name}</option>)}
        </select>
      </div>
    </div>
  </section>
}

function download(file: ReceiptFile) {
  const blob = new Blob([exportReceipt(file)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = receiptFileName(file)
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export function Results({ match, contentHash, onLobby, onRematch, onReplay }: ResultsProps) {
  const [file, setFile] = useState<ReceiptFile>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [watching, setWatching] = useState<number>()
  const lobbyButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { lobbyButton.current?.focus({ preventScroll: true }) }, [])
  const input = useRef<HTMLInputElement>(null)
  const replayButton = useRef<HTMLButtonElement>(null)
  const callback = useRef(onReplay)
  callback.current = onReplay
  const disposed = useRef(false)
  useLayoutEffect(() => () => {
    disposed.current = true
    callback.current(null)
  }, [])
  const summary = file?.receipt ?? match?.summary
  const reel = file ? file.reel ?? undefined : match?.reel
  const broadcast = summary?.players.every(p => p.bot)
  const compatible = summary?.contentHash === contentHash
  const canPlay = compatible && reel && reel.durationMs > 0
  const readOrSave = async (source?: File) => {
    if (busy) return
    setError('')
    setBusy(source ? 'Verifying…' : 'Preparing…')
    try {
      if (source) {
        const checked = await importReceipt(source)
        if (!disposed.current) setFile(checked)
      } else if (summary) {
        // Never sign an imported match with the viewer's device.
        const receipt = file ?? await createReceipt(summary, reel)
        if (!disposed.current) download(receipt)
      }
    } catch (cause) {
      if (!disposed.current) setError(cause instanceof LedgerError ? cause.message : 'Unable to process this match file.')
    } finally {
      if (!disposed.current) setBusy('')
    }
  }
  if (watching !== undefined && summary && reel && canPlay) {
    return <Replay reel={reel} summary={summary} initialSlot={watching} onReplay={onReplay} close={() => {
      onReplay(null)
      setWatching(undefined)
      requestAnimationFrame(() => replayButton.current?.focus())
    }} />
  }
  const open = <button class={summary ? '' : 'rs-primary'} disabled={!!busy} onClick={() => input.current?.click()}>
    <FileUp /> Open match file</button>
  return <section class="rs rs-results" onKeyDown={event => {
    if (event.code === 'Escape') {
      event.preventDefault()
      if (file && match) { setFile(undefined); setError('') }
      else onLobby()
    }
  }} aria-label={summary ? 'Results' : 'Verify match'}
    style={{ '--rs-port': 'url("' + new URL(import.meta.env.BASE_URL + 'media/port.webp', document.baseURI).href + '")' }}>
    <div class="rs-sheet">
      <header>
        <strong><i />ECHO PIER</strong>
        <span>{summary ? 'MATCH REPORT' : 'MATCH ARCHIVE'}</span>
        {summary && <time dateTime={summary.date}>
          <span>{new Date(summary.date).toLocaleString('en-GB', { hour12: false })} local</span>
          <span>{summary.date.slice(0, 19).replace('T', ' ')} UTC</span>
        </time>}
        <button ref={lobbyButton} onClick={onLobby}><ArrowLeft /> Lobby</button>
      </header>
      <input ref={input} type="file" hidden accept=".json,application/json" onChange={e => {
        const source = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (source) void readOrSave(source)
      }} />
      {summary ? <Score summary={summary} reel={compatible ? reel : undefined} imported={!!file}
        watch={canPlay && !busy ? setWatching : undefined} /> :
        <div class="rs-empty">
          <ShieldCheck size="2.5em" />
          <h1>Match archive</h1>
          <p>Choose a saved JSON file to verify its signature on this device,<br />view the score and watch the final round.</p>
          {open} JSON · up to {maxReceiptBytes / 1024 ** 2} MiB
        </div>}
      <footer>
        {summary && <>
          <div class="rs-info">
            {file ? <span><CheckCheck /> Verified · {file.signature.algorithm}
              {file.receipt.reelSha256 && <span title={file.receipt.reelSha256}> Replay SHA-256 {shortHash(file.receipt.reelSha256)}</span>}</span>
              : <span>LOCAL / {broadcast ? 'Showmatch' : 'Played here'}</span>}
            {!compatible ? <b>Replay unavailable. Map or rules version mismatch.</b> :
              <span>{mapData.displayName} / {canPlay ? 'Final round · ' + seconds(reel.durationMs) : 'No replay'}</span>}
          </div>
          <div class="rs-actions">
            {file && match ? <button class="rs-primary" disabled={!!busy} onClick={() => { setFile(undefined); setError('') }}>
              <ArrowLeft /> Back to this match</button>
              : onRematch && !file && <button class="rs-primary" onClick={onRematch}>{broadcast ? 'Watch again' : 'Play again'} <ArrowRight /></button>}
            {canPlay && <button ref={replayButton} class={(file ? match : onRematch) ? 'rs-play' : 'rs-primary'}
              disabled={!!busy} onClick={() => setWatching(-1)}><Play /> Watch replay</button>}
            <button class="rs-save" disabled={!!busy} onClick={() => void readOrSave()}><Download /> Save JSON</button>
            {open}
          </div>
        </>}
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
        <p>Signatures verify file integrity. Fair play and identity are unverified. Exports include player names and a public key that can link matches from this device.</p>
      </footer>
    </div>
  </section>
}
