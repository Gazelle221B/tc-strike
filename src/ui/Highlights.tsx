import { memo } from 'preact/compat'
import { Insignia } from './Brand'
import './highlights.css'

function Emblem({ head, rank }: { head: boolean; rank: number }) {
  return <svg class="ep-badge" viewBox="-112 -50 224 100" fill="currentColor" aria-hidden="true">
    <g class="ep-rays">
      {[-1, 1].map(x => <g key={x} transform={'scale(' + x + ' 1)'}>
        <path d="M25-16L109-29 93-15 28-6Z" />
        <path d="M30-1L88-10 75 1 32 7Z" opacity=".78" />
        {rank > 1 && <path d="M28 12L69 6 54 17 23 21Z" />}
        {rank > 2 && <path d="M23 25L47 21 33 32 13 36Z" fill="#fff9dd" />}
      </g>)}
    </g>
    <g class="ep-spin" fill="none">
      <circle r="43" stroke="currentColor" stroke-width="1.6" stroke-dasharray="19 6 2 6.77"/>
      <path d="M-40 -21A45 45 0 0 1 40 -21M-40 21A45 45 0 0 0 40 21" stroke="currentColor" stroke-width="3"/>
    </g>
    <path d="M0 -39L33-20V16L0 40-33 16V-20Z" fill="#091824" stroke="currentColor" stroke-width="3"/>
    <g class="ep-core">
      {head ? <>
        <circle r="15" fill="none" stroke="currentColor" stroke-width="4" />
        <path d="M-2-25H2V-9H-2ZM-2 9H2V25H-2ZM-25-2H-9V2H-25ZM9-2H25V2H9Z" />
        <path d="M0-6L6 0 0 6-6 0Z" fill="#fff" />
      </> : <>
        <path d="M-22 -6L-14 -18H14L22 -6 18 8 11 10 7 20H-7L-11 10-18 8Z" />
        <path fill="#0b1a23" d="M-16 -7L-3 -1-6 5-15 2ZM16 -7L3 -1 6 5 15 2ZM0 3L4 11H-4Z" />
      </>}
    </g>
  </svg>
}

export const Medal = memo(function Medal({ rank, head, name }: { rank: number; head: boolean; name: string }) {
  const title = rank >= 3 ? 'ACE' : rank === 2 ? 'DOUBLE KILL' : head ? 'HEADSHOT' : 'ELIMINATION'
  return <div class="ep-medal" data-rank={rank} data-head={head} aria-label="Elimination" role="status">
    <Emblem rank={rank} head={head} />
    <div class="ep-ribbon"><strong>{title}</strong>
      <span>{head && rank > 1 ? 'HS · ' : ''}<bdi>{name}</bdi></span>
    </div>
  </div>
})

export const RoundFinish = memo(function RoundFinish({ won, reason, round, final, ally, enemy, broadcast }: {
  won: boolean; reason: string; round: number; final: boolean; ally: number; enemy: number; broadcast?: 'ATK' | 'DEF'
}) {
  const title = broadcast && !final ? broadcast + ' WINS' : final ? won ? 'VICTORY' : 'DEFEAT' : won ? 'ROUND WON' : 'ROUND LOST'
  const context = final ? (broadcast ? broadcast + ' WINS · ' : '') + 'MATCH COMPLETE' : 'ROUND ' + String(round).padStart(2, '0')
  return <div class={'ep-finish' + (won ? ' ep-won' : '') + (final ? ' ep-final' : '')} role="status" aria-label={title}>
    <div class="ep-finish-wave" />
    <div class="ep-wipe">
      <div class="ep-finish-lines" />
      <div class="ep-finish-content">
        <div class="ep-finish-meta"><i />{context}<i /></div>
        <strong>{title}</strong>
        <span>{reason}</span>
      </div>
      <div class="ep-finish-lines" />
    </div>
    {final && <div class="ep-final-score"><b>{ally}</b><Insignia /><b>{enemy}</b></div>}
  </div>
})
