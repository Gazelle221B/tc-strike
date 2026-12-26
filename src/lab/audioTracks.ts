import { broadcastCalls } from '../audio/commentary'
import { radioCues, radioMarks } from '../audio/cues'
import type { RadioCue } from '../audio/cues'

export interface Track {
  id: string
  file: string
  title: string
  tab: string
  kind: 'Music' | 'Radio' | 'Effect'
  /** When the game plays it. soundStage.test.ts checks the effects against the match mixer. */
  use: string
  credit: string
  /** The score loops during play, so it loops here too. */
  loop: boolean
  /** Where the match radio cuts this recording into calls, in seconds. */
  calls?: { at: number; label: string }[]
}

const callNames: Record<RadioCue, string> = {
  attack: 'Attack', defend: 'Defend', plant: 'Planted', defuse: 'Defused', last: 'Last alive', win: 'Won', loss: 'Lost',
  swap: 'Swap', point: 'Match point', success: 'Victory', fail: 'Defeat',
}
const calls = (lang: keyof typeof radioMarks) => radioCues.map((cue, i) => ({ at: radioMarks[lang][i], label: callNames[cue] }))

const effect = (id: string, tab: string, title: string, use: string): Track =>
  ({ id, file: id + '.wav', title, tab, kind: 'Effect', use, credit: 'OpenAI Sound', loop: false })

export const tracks: Track[] = [
  { id: 'undertow', file: 'undertow.mp3', title: 'Undertow', tab: 'Undertow', kind: 'Music', use: 'Menus', credit: 'OpenAI Sound', loop: true },
  { id: 'breakwater', file: 'breakwater.mp3', title: 'Breakwater', tab: 'Breakwater', kind: 'Music', use: 'Showmatch',
    credit: 'ACE Music v1 Flash', loop: true },
  { id: 'radio-en', file: 'radio-en.mp3', title: 'Radio, English', tab: 'Radio EN', kind: 'Radio', use: '',
    credit: 'Built with Fish Audio Drama 3', loop: false, calls: calls('en') },
  { id: 'radio-ja', file: 'radio-ja.mp3', title: 'Radio, Japanese', tab: 'Radio JA', kind: 'Radio', use: '',
    credit: 'Built with Fish Audio Drama 3', loop: false, calls: calls('ja') },
  { id: 'caster', file: 'caster.mp3', title: 'Arena commentary', tab: 'Caster', kind: 'Radio', use: 'Showmatch',
    credit: 'Built with Fish Audio Drama 3', loop: false, calls: broadcastCalls.map(([, label, at]) => ({ at, label })) },
  effect('p9', 'P-9', 'P-9 report', 'P-9 gunshots'),
  effect('vesper', 'Vesper', 'Vesper report', 'Vesper gunshots'),
  effect('halcyon', 'Halcyon', 'Halcyon report', 'Halcyon gunshots'),
  effect('longbow', 'Longbow', 'Longbow report', 'Longbow gunshots'),
  effect('bolt', 'Bolt', 'Longbow bolt cycle', 'Longbow bolt action after a shot'),
  effect('latch', 'Latch', 'Reload latch', 'Reloads, traps and buttons'),
  effect('breach', 'Breach', 'Shutter collapse', 'Second hit on a shutter'),
  effect('tag', 'Tag', 'Hit tag', 'Body hits you land'),
  effect('crystal', 'Crystal', 'Headshot crystal', 'Headshots, multi kills'),
  effect('surge', 'Surge', 'Elimination surge', 'Eliminations, multi kills'),
  effect('victory', 'Victory', 'Victory swell', 'Round and match wins'),
]
