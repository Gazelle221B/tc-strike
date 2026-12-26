/** Recording data shared by the match mixer and the Sound stage. */

/** Calls in the order both radio files were recorded. */
export const radioCues = ['attack', 'defend', 'plant', 'defuse', 'last', 'win', 'loss', 'swap', 'point', 'success', 'fail'] as const
export type RadioCue = typeof radioCues[number]

/** Where each call starts, in decoded seconds. The two files use different pacing. The last mark ends the file. */
export const radioMarks = {
  en: [0, 2.59, 5.77, 7.13, 8.83, 10.78, 12.5, 13.99, 15.59, 16.94, 18.67, 20.29],
  ja: [0, 3.32, 6.61, 7.93, 9.31, 10.60, 12.61, 14.71, 16.61, 18.57, 20.25, 21.64],
}

/** By weapon id. `rate` and `weight` drive report.wav, the rest shapes the synthesized layers over it. */
export const gunfire = [
  { rate: 1, time: 0.06, band: 2400, weight: 0.16 },
  { rate: 1.28, time: 0.08, band: 2100, weight: 0.31 },
  { rate: 1.47, time: 0.06, band: 2900, weight: 0.29 },
  { rate: 1, time: 0.14, band: 1300, weight: 0.42 },
  { rate: 0.72, time: 0.30, band: 820, weight: 0.48 },
]

/** First latch.wav hit of a reload. */
export const reloadLatch = { rate: 0.98, weight: 0.25 }

/** A wall between the ear and the sound: 6 dB quieter, highs cut. */
export const wall = { gain: 10 ** (-6 / 20), hz: 900 }
