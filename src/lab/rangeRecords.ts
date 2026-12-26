/** Personal bests live in this browser only. */
const KEY = 'tc-strike:range:v1'
export const rangeWeapons = [1, 2, 3, 4] as const
export interface Best { score: number; accuracy: number; reaction: number }
export interface Records { weapon: number; best: Partial<Record<number, Best>> }

const finite = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max

export function parseRecords(json: string | null): Records {
  const records: Records = { weapon: 3, best: {} }
  let saved: { weapon?: unknown; best?: Record<string, Partial<Best> | null> } | null
  try { saved = JSON.parse(json ?? 'null') } catch { return records }
  if (typeof saved !== 'object' || saved === null) return records
  for (const id of rangeWeapons) {
    if (saved.weapon === id) records.weapon = id
    const best = saved.best?.[id]
    if (best && finite(best.score, 1e6) && finite(best.accuracy, 1) && finite(best.reaction, 60)) {
      records.best[id] = { score: Math.round(best.score), accuracy: best.accuracy, reaction: best.reaction }
    }
  }
  return records
}

export function loadRecords() {
  try { return parseRecords(localStorage.getItem(KEY)) } catch { return parseRecords(null) }
}

export function saveRecords(records: Records) {
  try { localStorage.setItem(KEY, JSON.stringify(records)) } catch { /* Bests still last for this visit. */ }
}
