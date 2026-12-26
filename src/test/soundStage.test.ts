import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { broadcastCalls, broadcastMarks } from '../audio/commentary'
import { radioCues } from '../audio/cues'
import type { RadioCue } from '../audio/cues'
import { PlayByPlay, Radio } from '../audio/radio'
import { Sfx } from '../audio/sfx'
import { layout } from '../game/layout'
import type { GameEvent, GameView, Vec3 } from '../game/layout'
import { defaultSettings } from '../game/settings'
import { ear, emitters, muzzle, nearestSpot, OCCLUDED_GAIN, OCCLUDED_HZ, place, standable } from '../lab/audioSpatial'
import { decodeDb, encodeDb, Fft, freqToUnit, loudest, LogRows, palette, resolution, ROWS, toDb, unitToFreq } from '../lab/audioSpectrum'
import { tracks } from '../lab/audioTracks'

const sine = (hz: number, amplitude: number, size: number, rate: number) =>
  Float32Array.from({ length: size }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / rate))

describe('sound stage spectrum', () => {
  it('reads a sine at its own frequency and level', () => {
    const rate = 48_000
    for (const [bin, amplitude] of [[20, 1], [85, 0.5], [900, 0.1]]) {
      const fft = new Fft(4096, rate)
      const hz = bin * rate / 4096
      const power = fft.run(sine(hz, amplitude, 4096, rate), 0)
      expect(power.indexOf(Math.max(...power))).toBe(bin)
      expect(toDb(power[bin])).toBeCloseTo(20 * Math.log10(amplitude), 2)
    }
  })

  it('matches a direct Fourier sum on noise', () => {
    const size = 64
    const samples = Float32Array.from({ length: size }, (_, i) => Math.sin(i * i * 1.7))
    const power = new Fft(size, 48_000).run(samples, 0)
    for (let bin = 0; bin < size / 2; bin++) {
      let re = 0, im = 0
      samples.forEach((sample, i) => {
        const value = sample * (1 - Math.cos(2 * Math.PI * i / size)) * 2 / size
        re += value * Math.cos(2 * Math.PI * bin * i / size)
        im -= value * Math.sin(2 * Math.PI * bin * i / size)
      })
      expect(power[bin]).toBeCloseTo(re * re + im * im, 5)
    }
  })

  it('puts tones on the labelled row of the log axis', () => {
    const rows = new LogRows(ROWS, 4096, 48_000)
    const out = new Uint8Array(ROWS)
    for (const hz of [120, 440, 1000, 6000, 15_000]) {
      rows.write(new Fft(4096, 48_000).run(sine(hz, 0.05, 4096, 48_000), 0), out)
      const peak = loudest(out)!
      // One FFT bin, or one row where rows are wider than a bin.
      expect(Math.abs(peak.hz - hz)).toBeLessThan(Math.max(12, hz * 0.025))
      expect(peak.db).toBeGreaterThan(-28)
      expect(peak.db).toBeLessThan(-25.5)
    }
    expect(unitToFreq(freqToUnit(777))).toBeCloseTo(777)
    expect(loudest(new Uint8Array(ROWS))).toBeUndefined()
  })

  it('treats samples outside the clip as silence and round-trips levels', () => {
    expect(Math.max(...new Fft(1024, 48_000).run(new Float32Array(10), -5000))).toBe(0)
    expect(decodeDb(encodeDb(-48))).toBeCloseTo(-48, 0)
    expect([encodeDb(-300), encodeDb(20)]).toEqual([0, 255])
  })

  it('uses finer timing for one-shots than for music', () => {
    expect(resolution(48)).toEqual({ cps: 60, size: 4096 })
    expect(resolution(0.32)).toEqual({ cps: 1000, size: 1024 })
  })

  it('gets lighter with level in both colour ramps', () => {
    for (const name of ['live', 'file'] as const) {
      const luma = [...palette(name)].map(c => (c & 255) * 0.2126 + (c >> 8 & 255) * 0.7152 + (c >> 16 & 255) * 0.0722)
      expect(luma.every((value, i) => !i || value >= luma[i - 1] - 0.8)).toBe(true)
    }
  })
})

describe('sound stage recordings', () => {
  // Written out on purpose. The match and the stage share one table, so only this catches a bad edit to it.
  const spoken: [cue: RadioCue, label: string, en: number, ja: number][] = [
    ['attack', 'Attack', 0, 0], ['defend', 'Defend', 2.59, 3.32], ['plant', 'Planted', 5.77, 6.61], ['defuse', 'Defused', 7.13, 7.93],
    ['last', 'Last alive', 8.83, 9.31], ['win', 'Won', 10.78, 10.6], ['loss', 'Lost', 12.5, 12.61], ['swap', 'Swap', 13.99, 14.71],
    ['point', 'Match point', 15.59, 16.61], ['success', 'Victory', 16.94, 18.57], ['fail', 'Defeat', 18.67, 20.25],
  ]
  it('cuts both radio files where each call was recorded, in the match and on the stage', async () => {
    expect(radioCues).toHaveLength(spoken.length)
    for (const lang of ['en', 'ja'] as const) {
      const starts = spoken.map(row => row[lang === 'en' ? 2 : 3])
      expect(tracks.find(track => track.id === 'radio-' + lang)!.calls).toEqual(spoken.map(([, label], i) => ({ at: starts[i], label })))

      const fake = mixer()
      vi.stubGlobal('fetch', fake.fetch)
      const ctx = new fake.FakeContext() as unknown as AudioContext
      const radio = new Radio(ctx, ctx.destination, { ...defaultSettings, radio: lang })
      const cues = vi.spyOn(PlayByPlay.prototype, 'cues')
      for (const [i, [cue]] of spoken.entries()) {
        cues.mockReturnValue([cue])
        radio.frame({} as GameView)
        await new Promise(resolve => setTimeout(resolve))
        const [, offset, duration] = fake.sources.at(-1)!.start.mock.calls[0]
        expect([cue, offset]).toEqual([cue, starts[i]])
        expect(offset + duration).toBeCloseTo(starts[i + 1] ?? { en: 20.29, ja: 21.64 }[lang])
      }
      expect(fake.sources.map(s => s.buffer.file)).toEqual(spoken.map(() => 'radio-' + lang + '.mp3'))
      cues.mockRestore()
    }
    vi.unstubAllGlobals()
  })

  it('uses the same eleven English call boundaries in the broadcast and the sound stage', async () => {
    const fake = mixer()
    vi.stubGlobal('fetch', fake.fetch)
    try {
      const ctx = new fake.FakeContext() as unknown as AudioContext
      const settings = { ...defaultSettings }
      const radio = new Radio(ctx, ctx.destination, settings, true)
      const markers = tracks.find(track => track.id === 'caster')?.calls
      expect(markers).toHaveLength(11)
      for (const [i, [cue, label, at]] of broadcastCalls.entries()) {
        expect(markers![i]).toEqual({ label, at })
        radio.frame({} as GameView, cue)
        await new Promise(resolve => setTimeout(resolve))
        const source = fake.sources.at(-1)!
        expect(source.buffer.file).toBe('caster.mp3')
        const [, offset, duration] = source.start.mock.calls[0]
        expect(offset).toBe(at)
        expect(offset + duration).toBeCloseTo(broadcastMarks[i + 1])
      }
      settings.radio = 'off'
      radio.frame({} as GameView, 'welcome')
      await new Promise(resolve => setTimeout(resolve))
      expect(fake.sources).toHaveLength(11)
    } finally { vi.unstubAllGlobals() }
  })

  it('points at files that ship with the game', () => {
    expect(tracks).toHaveLength(16)
    expect(new Set(tracks.map(track => track.file)).size).toBe(tracks.length)
    for (const { file } of tracks) expect(readFileSync(new URL('../../public/media/' + file, import.meta.url)).length).toBeGreaterThan(1000)
  })
})

interface FakeSource { playbackRate: { value: number }; buffer: { file: string }; start: ReturnType<typeof vi.fn> }

/** Records what the real match mixer builds, without a browser. */
function mixer() {
  const panners: { pan: { value: number } }[] = []
  const filters: { type: string; frequency: { value: number } }[] = []
  const gains: { gain: { value: number } }[] = []
  const param = (value = 0) => {
    const p = { value, setValueAtTime: () => p, exponentialRampToValueAtTime: () => p, linearRampToValueAtTime: () => p,
      setTargetAtTime: () => p, cancelScheduledValues: () => p }
    return p
  }
  const node = (extra = {}) => ({ connect: (next: unknown) => next, disconnect() {}, start() {}, stop() {}, ...extra })
  const keep = <T,>(list: T[], item: T) => { list.push(item); return item }
  const sources: FakeSource[] = []
  class FakeContext {
    state = 'running'; currentTime = 1; sampleRate = 100; destination = node()
    resume = async () => {}
    close = async () => {}
    createGain = () => keep(gains, node({ gain: param(1) }) as never)
    createStereoPanner = () => keep(panners, node({ pan: param() }) as never)
    createBiquadFilter = () => keep(filters, node({ type: '', frequency: param() }) as never)
    createDynamicsCompressor = () => node({ threshold: param(), ratio: param() })
    createOscillator = () => node({ frequency: param() })
    createBufferSource = () => keep(sources, node({ playbackRate: param(1), start: vi.fn() }) as never)
    createBuffer = (_: number, length: number) => ({ duration: 1, getChannelData: () => new Float32Array(length) })
    decodeAudioData = async (bytes: { file: string }) => ({ duration: 1, file: bytes.file })
  }
  const fetch = async (url: string) => ({ ok: true, arrayBuffer: async () => ({ file: url.split('/').at(-1) }) })
  return { FakeContext, panners, filters, gains, sources, fetch }
}

describe('sound stage effect notes', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Media files the real mixer starts for one event caused by the local player. */
  const played = async (kind: number, chain = 1, scoreAtk = 1, arg = 0) => {
    const fake = mixer()
    vi.stubGlobal('AudioContext', fake.FakeContext)
    vi.stubGlobal('fetch', fake.fetch)
    const sfx = new Sfx({ ...defaultSettings }, () => true, false)
    await sfx.resume()
    await new Promise(resolve => setTimeout(resolve))
    const view = { header: { localSlot: 0, winner: layout.winner.atk, scoreAtk, scoreDef: 0 }, view: { spectateSlot: layout.none },
      local: { magPrimary: 4, magPistol: 10 },
      players: [{ slot: 0, hp: 100, weaponId: arg, flags: kind === layout.eventKind.reloadStart ? layout.playerFlags.reloading : 0 }] } as unknown as GameView
    const event = { kind, slotA: 0, slotB: 1, arg, tickLo: 1, position: [0, 0, 0], source: [0, 0, 0] } as unknown as GameEvent
    sfx.frame(view, [event], [0, 0, 0], 0, chain)
    sfx.dispose()
    return fake.sources.filter(s => s.buffer.file).map(s => ({ file: s.buffer.file, rate: s.playbackRate.value }))
  }
  const files = async (...args: Parameters<typeof played>) => [...new Set((await played(...args)).map(s => s.file))]
  const use = (file: string) => tracks.find(track => track.file === file)!.use

  it('plays a spatial break only on a nearby, fresh shutter transition', async () => {
    const fake = mixer()
    vi.stubGlobal('AudioContext', fake.FakeContext)
    vi.stubGlobal('fetch', fake.fetch)
    const sfx = new Sfx({ ...defaultSettings }, () => true, false)
    await sfx.resume()
    await new Promise(resolve => setTimeout(resolve))
    const step = (tick: number, flags: number, ear: Vec3 = [18.5, 1.6, 6]) => {
      const view = { header: { tick, flags, roundNo: 1, epoch: 0, phase: layout.phase.live, localSlot: 0 },
        view: { spectateSlot: layout.none }, players: [{ slot: 0, flags: 0 }] } as unknown as GameView
      sfx.frame(view, [], ear, 0)
    }
    const clips = () => fake.sources.filter(s => s.buffer.file).map(s => s.buffer.file)
    step(10, 9)
    step(11, 9)
    sfx.reset()
    step(0, 1)
    step(2, 5)
    expect(clips()).toEqual(['latch.wav'])
    step(14, 9)
    step(15, 9)
    expect(clips()).toEqual(['latch.wav', 'breach.wav'])
    expect(fake.panners.at(-1)!.pan.value).toBeGreaterThan(0)
    sfx.reset()
    step(33, 1)
    step(34, 9, [-22, 1.6, 20])
    step(242, 41)
    expect(clips()).toHaveLength(2)
    expect(use('breach.wav')).toMatch(/second hit/i)
    sfx.dispose()
  })

  it('says when the match really plays each recording', async () => {
    const { eventKind: kind } = layout
    expect(await files(kind.hitBody)).toEqual(['tag.wav'])
    expect(use('tag.wav')).toMatch(/body hits/i)
    expect(await files(kind.hitHead)).toEqual(['crystal.wav'])
    expect(await files(kind.kill, 1)).toEqual(['surge.wav'])
    expect(await files(kind.kill, 2)).toEqual(['surge.wav', 'crystal.wav'])
    expect(use('crystal.wav')).toMatch(/headshots.*multi kills/i)
    expect(use('surge.wav')).toMatch(/eliminations.*multi kills/i)
    expect(await files(kind.roundEnd)).toEqual(['victory.wav'])
    expect(await files(kind.roundEnd, 1, 99)).toContain('victory.wav')
    expect(use('victory.wav')).toMatch(/round.*match wins/i)
    for (const [weapon, file, name] of [[1, 'p9.wav', 'P-9'], [2, 'vesper.wav', 'Vesper'],
      [3, 'halcyon.wav', 'Halcyon'], [4, 'longbow.wav', 'Longbow']] as const) {
      expect((await played(kind.shot, 1, 1, weapon))[0]).toEqual({ file, rate: 1 })
      expect(use(file)).toBe(name + ' gunshots')
    }
    expect(use('bolt.wav')).toMatch(/Longbow bolt action after a shot/i)
    expect(await files(kind.reloadStart, 1, 1, 1)).toEqual(['latch.wav'])
    expect(await files(kind.anchor)).toEqual(['latch.wav'])
    expect(use('latch.wav')).toMatch(/reloads.*traps/i)
  })
})

describe('sound stage spatial rules', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Recorded layer by hand: [file, playback rate, gain]. */
  const recipes: Record<string, [string, number, number]> = {
    'shot-1': ['p9.wav', 1, 0.46], 'shot-2': ['vesper.wav', 1, 0.40], 'shot-3': ['halcyon.wav', 1, 0.55],
    'shot-4': ['longbow.wav', 1, 0.63], reload: ['latch.wav', 0.98, 0.25],
  }
  it('demonstrates every gun and the reload with the intended recipe', () => {
    expect(Object.fromEntries(emitters.map(e => [e.id, [e.clip, e.rate, e.gain]]))).toEqual(recipes)
    expect([OCCLUDED_HZ, OCCLUDED_GAIN]).toEqual([900, expect.closeTo(0.5012, 4)])
  })

  const listener = { x: 2, z: -8 }
  const cases = [
    { source: { x: 12, z: -20 }, yaw: 0 }, { source: { x: -9, z: 3 }, yaw: 1.1 },
    { source: { x: 2.5, z: -5 }, yaw: -2.4 }, { source: { x: -2, z: -8 }, yaw: 3 },
  ]
  for (const emitter of emitters) for (const clear of [true, false]) {
    it(`matches the match mixer for ${emitter.label}, ${clear ? 'in sight' : 'behind a wall'}`, async () => {
      for (const { source, yaw } of cases) {
        const fake = mixer()
        vi.stubGlobal('AudioContext', fake.FakeContext)
        vi.stubGlobal('fetch', fake.fetch)
        const seen: Vec3[][] = []
        const sfx = new Sfx({ ...defaultSettings }, (from, to) => { seen.push([from, to]); return clear }, false)
        await sfx.resume()
        await new Promise(resolve => setTimeout(resolve))
        const before = fake.gains.length
        const reload = emitter.id === 'reload'
        const weapon = reload ? 1 : Number(emitter.id.slice(5))
        const event = { kind: reload ? layout.eventKind.reloadStart : layout.eventKind.shot, slotA: 3, slotB: 255, arg: weapon,
          tickLo: 1, position: [source.x, 0, source.z], source: [source.x, 0, source.z] } as unknown as GameEvent
        const view = { header: { localSlot: 0 }, view: { spectateSlot: layout.none }, players: [] } as unknown as GameView
        sfx.frame(view, [event], ear(listener), yaw)
        const expected = place(listener, yaw, source, emitter.radius, clear)
        if (!expected.audible) {
          expect(fake.panners).toHaveLength(0)
          continue
        }
        expect(seen[0]).toEqual([ear(listener), muzzle(source)])
        expect(fake.panners[0].pan.value).toBeCloseTo(expected.pan, 6)
        expect(fake.gains[before].gain.value).toBeCloseTo(expected.gain, 6)
        // Synth layers use filters too, so look for the wall filter among them by order.
        if (clear) expect(fake.filters[0]?.frequency.value).not.toBe(900)
        else expect(fake.filters[0]).toMatchObject({ type: 'lowpass', frequency: { value: 900 } })
        const [file, rate, gain] = recipes[emitter.id]
        const recorded = fake.sources.find(s => s.buffer.file)!
        expect([recorded.buffer.file, recorded.playbackRate.value]).toEqual([file, rate])
        // The gate comes first, then the recorded layer.
        expect(fake.gains[before + 1].gain.value).toBe(gain)
        sfx.dispose()
      }
    })
  }

  it('reports direction from where the player faces', () => {
    const north = place({ x: 0, z: 0 }, 0, { x: 10, z: 0 }, 60, true)
    expect([north.pan, north.bearing]).toEqual([1, 90])
    const east = place({ x: 0, z: 0 }, -Math.PI / 2, { x: 10, z: 0 }, 60, true)
    expect(east.pan).toBeCloseTo(0)
    expect(east.bearing).toBeCloseTo(0)
  })

  it('only lets markers stand on open ground', () => {
    expect(standable({ x: 0, z: 90 })).toBe(false)
    expect(standable(nearestSpot({ x: 10, z: 5 }))).toBe(true)
  })
})
