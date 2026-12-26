import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeEvents, layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { initSync } from '../game/pkg/cs_core.js'
import { ReelRecorder, reelLimits } from '../game/reel'
import type { Reel } from '../game/reel'
import { LocalSim } from '../game/sim'
import type * as Ledger from '../game/ledger'

initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })

/** Plays a whole match between bots and records it like the draw loop does. */
async function playMatch() {
  const seed = 0x4d495354
  const sim = await LocalSim.create(seed)
  try {
    const { game } = sim
    game.set_solo(true)
    for (let slot = 0; slot < 6; slot++) expect(game.set_slot(slot, slot < 3 ? 0 : 1, 2, 1)).toBe(true)
    const recorder = new ReelRecorder()
    for (let tick = 0; tick < 64 * 60 * 40; tick++) {
      game.tick()
      const view = sim.readView(0, 1)
      recorder.push(view, decodeEvents(game.take_events()))
      if (view.header.phase === layout.phase.matchEnd) {
        return { view, reel: recorder.finish()!, seed, contentHash: game.content_hash() }
      }
    }
    throw new Error('The match did not end')
  } finally {
    sim.game.free()
  }
}

const match: { view: GameView; reel: Reel; seed: number; contentHash: number } = await playMatch()

/** The part of IndexedDB that the ledger uses. */
function fakeStorage(rejects: (algorithm: string) => boolean = () => false) {
  const saved = new Map<string, unknown>()
  const later = (run: () => void) => { setTimeout(run) }
  const settle = (read: () => unknown) => {
    const request: { result?: unknown; onsuccess?: () => void } = {}
    later(() => {
      request.result = read()
      request.onsuccess?.()
    })
    return request
  }
  const database = {
    close() {},
    createObjectStore() {},
    transaction() {
      let aborted = false
      const transaction: Record<string, unknown> & { oncomplete?: () => void; onabort?: () => void } = {
        abort: () => { aborted = true },
        objectStore: () => ({
          get: (key: string) => {
            // Reading and writing in one callback makes the transaction atomic, as in a browser.
            later(() => later(() => { (aborted ? transaction.onabort : transaction.oncomplete)?.() }))
            return settle(() => saved.get(key))
          },
          put: (value: CryptoKeyPair, key: string) => {
            if (rejects(value.privateKey.algorithm.name)) throw new DOMException('No clone', 'DataCloneError')
            saved.set(key, value)
          },
        }),
      }
      return transaction
    },
  }
  return { saved, api: { open: () => settle(() => database) } }
}

let ledger: typeof Ledger
// The device signer is remembered per page, so every test gets a new page.
const reload = async () => {
  vi.resetModules()
  ledger = await import('../game/ledger')
}
const summary = () => ledger.summarizeMatch(match.view, { ...match, nameOf: (slot) => slot ? undefined : 'Mist' })
const code = (value: string) => expect.objectContaining({ code: value })

beforeEach(async () => {
  vi.stubGlobal('indexedDB', fakeStorage().api)
  await reload()
})
afterEach(() => { vi.unstubAllGlobals() })

describe('receipts', () => {
  it('round-trips a recorded match through a file', async () => {
    expect(match.reel.durationMs).toBeGreaterThan(4000)
    const file = await ledger.createReceipt(summary(), match.reel)
    const text = ledger.exportReceipt(file)
    for (const source of [text, new Blob([text])]) expect(await ledger.importReceipt(source)).toEqual(file)
    const { header, players } = match.view
    expect(file.reel).toEqual(match.reel)
    expect(file.receipt).toMatchObject({
      seed: match.seed, contentHash: match.contentHash, localSlot: 0,
      result: { winner: header.winner - 1, scoreAtk: header.scoreAtk, scoreDef: header.scoreDef, rounds: header.roundNo },
    })
    expect(Math.max(header.scoreAtk, header.scoreDef)).toBe(7)
    expect(file.receipt.players.map((p) => p.kills)).toEqual(players.map((p) => p.kills))
    expect(file.receipt.players.slice(0, 2).map((p) => p.name)).toEqual(['Mist', 'Player 2'])
    expect(ledger.receiptFileName(file)).toMatch(/^echo-pier-\d{8}T\d{6}Z\.json$/)
  })

  it('works without a reel', async () => {
    const file = await ledger.createReceipt(summary())
    expect(file).toMatchObject({ reel: null, receipt: { reelSha256: null } })
    expect(await ledger.importReceipt(ledger.exportReceipt(file))).toEqual(file)
  })

  it('cleans names into a stable form', async () => {
    const nameOf = () => '\u202eabcdefghijklmno pq'
    const file = await ledger.createReceipt(ledger.summarizeMatch(match.view, { ...match, nameOf }))
    expect(file.receipt.players[0].name).toBe('abcdefghijklmno')
    await expect(ledger.importReceipt(ledger.exportReceipt(file))).resolves.toEqual(file)
  })

  it('refuses unfinished and inconsistent matches', async () => {
    const live = structuredClone(match.view)
    live.header.phase = layout.phase.live
    expect(() => ledger.summarizeMatch(live, { ...match, nameOf: () => '' })).toThrow(code('not-finished'))
    const wrong = summary()
    wrong.result.winner = wrong.result.winner ? 0 : 1
    await expect(ledger.createReceipt(wrong)).rejects.toEqual(code('invalid-match'))
    await expect(ledger.createReceipt({ ...summary(), seed: -1 })).rejects.toEqual(code('invalid-match'))
    await expect(ledger.createReceipt({ ...summary(), roomCode: 'ABCDE' } as never)).rejects.toEqual(code('invalid-match'))
  })

  it.each<[string, string, (file: any) => void]>([
    ['a changed score', 'bad-signature', (f) => { f.receipt.players[0].kills ^= 1 }],
    ['a changed seed', 'bad-signature', (f) => { f.receipt.seed++ }],
    ['a changed date', 'bad-signature', (f) => { f.receipt.date = '2020-01-01T00:00:00.000Z' }],
    ['a changed signature', 'bad-signature', (f) => { f.signature.value = (f.signature.value.startsWith('00') ? '01' : '00') + f.signature.value.slice(2) }],
    ['another key', 'bad-signature', (f) => { f.signature.publicKey = '11'.repeat(32) }],
    ['a changed reel', 'bad-reel', (f) => { const p = f.reel.frames[0].view.players[0]; p.hp = p.hp === 100 ? 99 : p.hp + 1 }],
    ['a removed reel', 'bad-reel', (f) => { f.reel = null }],
    ['a changed reel hash', 'bad-signature', (f) => { f.receipt.reelSha256 = null; f.reel = null }],
    ['an unsafe reel', 'invalid-file', (f) => { f.reel.frames[0].view.players[0].slot = 99 }],
    ['markup in a long name', 'invalid-file', (f) => { f.receipt.players[0].name = '<img src=x onerror=1>' }],
    ['an invisible name', 'invalid-file', (f) => { f.receipt.players[0].name = 'a\u202eb' }],
    ['too many players', 'invalid-file', (f) => { f.receipt.players = Array(11).fill(f.receipt.players[0]) }],
    ['an impossible date', 'invalid-file', (f) => { f.receipt.date = '2026-02-31T00:00:00.000Z' }],
    ['an unknown algorithm', 'invalid-file', (f) => { f.signature.algorithm = 'none' }],
    ['a short key', 'invalid-file', (f) => { f.signature.publicKey = '11' }],
    ['an extra field', 'invalid-file', (f) => { f.note = 1 }],
    ['another format', 'invalid-file', (f) => { f.format = 'x' }],
    ['a newer version', 'unsupported-version', (f) => { f.version = 2 }],
  ])('rejects %s', async (_, expected, change) => {
    const file = JSON.parse(ledger.exportReceipt(await ledger.createReceipt(summary(), match.reel)))
    change(file)
    await expect(ledger.importReceipt(JSON.stringify(file))).rejects.toEqual(code(expected))
  })

  it.each(['', '{', 'null', '[]', '1', '{"__proto__":{}}', '['.repeat(100_000)])('rejects malformed text %#', async (text) => {
    await expect(ledger.importReceipt(text)).rejects.toEqual(code('invalid-file'))
  })

  it('checks the size before reading a file', async () => {
    const blob = new Blob(['x'.repeat(ledger.maxReceiptBytes + 1)])
    const read = vi.spyOn(blob, 'text')
    await expect(ledger.importReceipt(blob)).rejects.toEqual(code('too-large'))
    expect(read).not.toHaveBeenCalled()
    await expect(ledger.importReceipt('あ'.repeat(ledger.maxReceiptBytes / 2))).rejects.toEqual(code('too-large'))
  })

  it('fits the largest broadcast reel into the size limit', async () => {
    const frame = structuredClone(match.reel.frames[0]) as any
    const { header } = frame.view
    const long = -123.45678710937501
    frame.view.players = Array.from({ length: 10 }, (_, slot) => ({
      ...frame.view.players[0], slot, position: [long, long, long], yaw: 65_535, pitch: -32_767 }))
    const recorder = new ReelRecorder(25)
    const event = { kind: 67, slotA: 255, slotB: 255, arg: 255, tickLo: 65_535, position: [long, long, long], source: [long, long, long] }
    for (let tick = 0; tick <= 1600; tick++) {
      header.tick = 4_000_000_000 + tick
      recorder.push(frame.view, Array(tick % 6 ? 2 : 3).fill(event))
    }
    const reel = recorder.finish()!
    expect(reel.frames.length).toBeGreaterThan(reelLimits.frames - 3)
    const text = ledger.exportReceipt(await ledger.createReceipt(summary(), reel))
    await expect(ledger.importReceipt(text)).resolves.toMatchObject({ reel: { durationMs: 25_000 } })
  })
})

describe('device key', () => {
  it('persists one non-extractable key', async () => {
    const { saved, api } = fakeStorage()
    vi.stubGlobal('indexedDB', api)
    const first = await ledger.deviceSigner()
    expect(first).toMatchObject({ algorithm: 'Ed25519', persistent: true })
    const { privateKey } = saved.get('device') as CryptoKeyPair
    expect(privateKey.extractable).toBe(false)
    await expect(crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow()
    await reload()
    expect((await ledger.deviceSigner()).publicKey).toBe(first.publicKey)
  })

  it('agrees on one key when two tabs start together', async () => {
    const other = ledger
    await reload()
    const [a, b] = await Promise.all([ledger.deviceSigner(), other.deviceSigner()])
    expect(a.publicKey).toBe(b.publicKey)
  })

  it.each([
    ['cannot be generated', () => {
      const generate = crypto.subtle.generateKey.bind(crypto.subtle) as (...args: any[]) => Promise<CryptoKeyPair>
      vi.spyOn(crypto.subtle, 'generateKey').mockImplementation(((algorithm: { name: string }, ...rest: unknown[]) =>
        algorithm.name === 'Ed25519' ? Promise.reject(new DOMException('', 'NotSupportedError')) : generate(algorithm, ...rest)) as never)
    }],
    ['cannot be stored', () => { vi.stubGlobal('indexedDB', fakeStorage((name) => name === 'Ed25519').api) }],
  ])('uses ECDSA P-256 when Ed25519 keys %s', async (_, arrange) => {
    arrange()
    try {
      expect(await ledger.deviceSigner()).toMatchObject({ algorithm: 'ECDSA-P256-SHA256', persistent: true })
      const file = await ledger.createReceipt(summary())
      expect(await ledger.importReceipt(ledger.exportReceipt(file))).toEqual(file)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it.each([
    ['missing', undefined],
    ['denied', { open() { throw new DOMException('Denied', 'SecurityError') } }],
    ['read-only', fakeStorage(() => true).api],
  ])('signs with a key for this page when storage is %s', async (_, storage) => {
    vi.stubGlobal('indexedDB', storage)
    const signer = await ledger.deviceSigner()
    expect(signer.persistent).toBe(false)
    expect(await ledger.deviceSigner()).toBe(signer)
    const file = await ledger.createReceipt(summary())
    expect(await ledger.importReceipt(ledger.exportReceipt(file))).toEqual(file)
  })

  it('reports missing WebCrypto and unsupported verification', async () => {
    const text = ledger.exportReceipt(await ledger.createReceipt(summary()))
    const importKey = vi.spyOn(crypto.subtle, 'importKey').mockRejectedValue(new DOMException('', 'NotSupportedError'))
    await expect(ledger.importReceipt(text)).rejects.toEqual(code('unsupported-algorithm'))
    importKey.mockRestore()
    vi.stubGlobal('crypto', {})
    await reload()
    await expect(ledger.deviceSigner()).rejects.toEqual(code('crypto-unavailable'))
    await expect(ledger.createReceipt(summary(), match.reel)).rejects.toEqual(code('crypto-unavailable'))
    await expect(ledger.importReceipt(text)).rejects.toEqual(code('crypto-unavailable'))
  })
})
