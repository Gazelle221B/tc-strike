/**
 * Signed match receipts, stored as one JSON file that the player keeps or shares.
 *
 * What a valid signature means: the file has not changed since it was signed by the device that holds
 * the private half of `publicKey`. It does NOT prove that the match was fair, that the result is true,
 * or who played. Whoever runs a modified client can sign anything, and names are self-declared.
 *
 * The private key is a non-extractable WebCrypto key in this origin's IndexedDB. Nothing is sent over
 * the network. A receipt never contains room codes or node ids. The public key is the same in every
 * receipt from one device, so receipts from that device can be linked to each other.
 */
import { cleanName } from '../net/protocol'
import { layout } from './layout'
import type { GameView } from './layout'
import { integer, list, parseReel, shape } from './reel'
import type { Parser, Reel } from './reel'

/** Applies to both export and import, in UTF-8 bytes. A full 20 s, ten-player reel fits. */
export const maxReceiptBytes = 4 * 1024 * 1024

const format = 'echo-pier-receipt'
const version = 1

const messages = {
  'not-finished': 'Finish this match before saving the recording.',
  'invalid-match': 'This match is missing required results.',
  'crypto-unavailable': 'Signing requires a compatible browser and a secure connection.',
  'too-large': 'This match file exceeds the size limit.',
  'invalid-file': 'This is not an Echo Pier match file.',
  'unsupported-version': 'This match file uses an unsupported version.',
  'unsupported-algorithm': 'This browser cannot verify this signature type.',
  'bad-signature': 'The file does not match its signature.',
  'bad-reel': 'The replay does not match the signed result.',
} as const

export type LedgerErrorCode = keyof typeof messages

/** `message` is ready to show to the player. */
export class LedgerError extends Error {
  constructor(readonly code: LedgerErrorCode, cause?: unknown) {
    super(messages[code], { cause })
    this.name = 'LedgerError'
  }
}

export interface ReceiptPlayer { slot: number; name: string; team: 0 | 1; bot: boolean; kills: number; deaths: number }

/** Everything the signature covers. Teams are the sides held when the match ended. */
export interface MatchReceipt {
  /** ISO 8601, UTC, from this device's clock. */
  date: string
  /** `Game.content_hash()`: rules and map. Compare it with the running game before playing the reel. */
  contentHash: number
  seed: number
  result: { winner: 0 | 1; scoreAtk: number; scoreDef: number; rounds: number }
  /** The slot of the player who exported this receipt. */
  localSlot: number
  players: ReceiptPlayer[]
  /** SHA-256 of the reel in this file, or null without one. */
  reelSha256: string | null
}

export type MatchSummary = Omit<MatchReceipt, 'reelSha256'>
type Algorithm = 'Ed25519' | 'ECDSA-P256-SHA256'

export interface ReceiptFile {
  format: typeof format
  version: typeof version
  receipt: MatchReceipt
  signature: { algorithm: Algorithm; publicKey: string; value: string }
  reel: Reel | null
}

export interface Signer {
  readonly algorithm: Algorithm
  /** Hex, raw encoding. */
  readonly publicKey: string
  /** False when storage was denied: the key lasts until the page closes. Receipts still verify. */
  readonly persistent: boolean
  sign(data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>
}

const algorithms: Record<Algorithm, {
  key: { name: string; namedCurve?: string }; sign: { name: string; hash?: string }; publicKeyBytes: number
}> = {
  Ed25519: { key: { name: 'Ed25519' }, sign: { name: 'Ed25519' }, publicKeyBytes: 32 },
  'ECDSA-P256-SHA256': {
    key: { name: 'ECDSA', namedCurve: 'P-256' }, sign: { name: 'ECDSA', hash: 'SHA-256' }, publicKeyBytes: 65,
  },
}
const algorithmNames = Object.keys(algorithms) as Algorithm[]

const hex = (data: ArrayBuffer) => Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16))
const utf8 = (text: string) => new TextEncoder().encode(text)
const sha256 = async (text: string) => hex(await subtle().digest('SHA-256', utf8(text)))
// Parsers rebuild objects in a fixed key order, so JSON.stringify is canonical for parsed values.
const signedBytes = (receipt: MatchReceipt) => utf8(format + '/v' + version + '\n' + JSON.stringify(receipt))

function subtle() {
  // Undefined outside secure contexts, despite its type.
  const api = globalThis.crypto?.subtle as SubtleCrypto | undefined
  if (!api) throw new LedgerError('crypto-unavailable')
  return api
}

// --- Device key ---

const keyId = 'device'
const storeName = 'keys'

function request<T>(source: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    source.onsuccess = () => resolve(source.result)
    source.onerror = () => reject(source.error)
  })
}

function openStore() {
  const opening = indexedDB.open('tc-strike:ledger', 1)
  opening.onupgradeneeded = () => { opening.result.createObjectStore(storeName) }
  return request(opening)
}

function algorithmOf(pair: unknown): Algorithm | undefined {
  const { privateKey, publicKey } = (pair ?? {}) as Partial<CryptoKeyPair>
  if (!(privateKey instanceof CryptoKey) || !(publicKey instanceof CryptoKey) || privateKey.type !== 'private' ||
      privateKey.extractable || !privateKey.usages.includes('sign') || publicKey.type !== 'public') return undefined
  return algorithmNames.find((name) => {
    const { key } = algorithms[name]
    return key.name === privateKey.algorithm.name && key.name === publicKey.algorithm.name &&
      key.namedCurve === (privateKey.algorithm as EcKeyAlgorithm).namedCurve
  })
}

async function toSigner(pair: CryptoKeyPair, algorithm: Algorithm, persistent: boolean): Promise<Signer> {
  const publicKey = hex(await subtle().exportKey('raw', pair.publicKey))
  return {
    algorithm, publicKey, persistent,
    sign: (data) => subtle().sign(algorithms[algorithm].sign, pair.privateKey, data),
  }
}

/** Saves the pair unless another tab was first, and returns the pair that is stored. */
function store(database: IDBDatabase, pair: CryptoKeyPair) {
  return new Promise<CryptoKeyPair>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite')
    const keys = transaction.objectStore(storeName)
    let result = pair
    let failure: unknown
    transaction.oncomplete = () => resolve(result)
    transaction.onabort = () => reject(failure ?? transaction.error)
    const existing = keys.get(keyId)
    existing.onsuccess = () => {
      if (algorithmOf(existing.result)) {
        result = existing.result
        return
      }
      try {
        keys.put(pair, keyId)
      } catch (error) {
        failure = error
        transaction.abort()
      }
    }
  })
}

async function createSigner(): Promise<Signer> {
  subtle()
  let database: IDBDatabase | undefined
  try {
    database = await openStore()
    const saved: unknown = await request(database.transaction(storeName).objectStore(storeName).get(keyId))
    const algorithm = algorithmOf(saved)
    if (algorithm) return await toSigner(saved as CryptoKeyPair, algorithm, true)
  } catch {
    // Storage is denied or broken. Fall through to a key for this page only.
    database?.close()
    database = undefined
  }
  try {
    let session: { pair: CryptoKeyPair; algorithm: Algorithm } | undefined
    let cause: unknown
    for (const algorithm of algorithmNames) {
      let pair: CryptoKeyPair
      try {
        pair = await subtle().generateKey(algorithms[algorithm].key, false, ['sign', 'verify']) as CryptoKeyPair
      } catch (error) {
        cause = error
        continue
      }
      session ??= { pair, algorithm }
      if (!database) break
      try {
        const stored = await store(database, pair)
        return await toSigner(stored, algorithmOf(stored) ?? algorithm, true)
      } catch {
        // Some browsers can use Ed25519 but cannot store its keys, so try the next algorithm.
      }
    }
    if (!session) throw new LedgerError('crypto-unavailable', cause)
    return await toSigner(session.pair, session.algorithm, false)
  } finally {
    database?.close()
  }
}

let current: Promise<Signer> | undefined

/**
 * The signer for this device, created on first use. Denied storage yields a signer with
 * `persistent: false`. Throws `crypto-unavailable` without WebCrypto; reels still play in that case.
 */
export function deviceSigner(): Promise<Signer> {
  current ??= createSigner().catch((error: unknown) => {
    current = undefined
    throw error
  })
  return current
}

// --- Validation ---

const u8 = integer(0, 0xff)
const u32 = integer(0, 0xffffffff)
const slot = integer(0, layout.maxSlots - 1)

function literal<const T extends string | number | boolean>(...allowed: T[]): Parser<T> {
  return (value) => {
    const found = allowed.find((item) => item === value)
    if (found === undefined) throw new TypeError('Unexpected value')
    return found
  }
}

function text(valid: (value: string) => boolean): Parser<string> {
  return (value) => {
    if (typeof value !== 'string' || !valid(value)) throw new TypeError('Invalid text')
    return value
  }
}

const hexText = (bytes: number) => text((value) => value.length === bytes * 2 && /^[0-9a-f]*$/.test(value))
// Cutting a name to length can expose a trailing space, so clean it twice.
const displayName = (name: string) => cleanName(cleanName(name))

const summaryFields = {
  date: text((value) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value),
  contentHash: u32,
  seed: u32,
  result: shape<MatchReceipt['result']>({
    winner: literal(layout.team.atk, layout.team.def), scoreAtk: u8, scoreDef: u8, rounds: integer(1, 0xff),
  }),
  localSlot: slot,
  players: list(shape<ReceiptPlayer>({
    slot, name: text((value) => value.length > 0 && value.length <= 32 && displayName(value) === value),
    team: literal(layout.team.atk, layout.team.def), bot: literal(true, false), kills: u8, deaths: u8,
  }), 1, layout.maxSlots),
}
const parseSummaryFields = shape<MatchSummary>(summaryFields)
const parseReceiptFields = shape<MatchReceipt>({
  ...summaryFields, reelSha256: (value) => value === null ? null : hexText(32)(value),
})

function checkMatch<T extends MatchSummary>(match: T): T {
  const { winner, scoreAtk, scoreDef } = match.result
  const slots = new Set(match.players.map((p) => p.slot))
  if (slots.size !== match.players.length || !slots.has(match.localSlot) ||
      (winner === layout.team.atk ? scoreAtk <= scoreDef : scoreDef <= scoreAtk)) {
    throw new TypeError('Inconsistent match')
  }
  return match
}

const parseFile = shape<ReceiptFile>({
  format: literal(format), version: literal(version),
  receipt: (value) => checkMatch(parseReceiptFields(value)),
  signature: (value) => {
    const signature = shape<ReceiptFile['signature']>({
      algorithm: literal(...algorithmNames), publicKey: text((key) => key.length <= 130), value: hexText(64),
    })(value)
    hexText(algorithms[signature.algorithm].publicKeyBytes)(signature.publicKey)
    return signature
  },
  reel: (value) => value === null ? null : parseReel(value),
})

// --- Receipts ---

/**
 * Collects the result from a match-end view. `nameOf` returns the display name of a slot. Names are
 * cleaned like room names, and an empty one becomes "Player N".
 */
export function summarizeMatch(view: GameView, match: {
  seed: number; contentHash: number; nameOf(slot: number): string | undefined; date?: Date
}): MatchSummary {
  const h = view.header
  if (h.phase !== layout.phase.matchEnd || h.winner === layout.winner.none) throw new LedgerError('not-finished')
  const { def, bot } = layout.playerFlags
  return {
    date: (match.date ?? new Date()).toISOString(),
    contentHash: match.contentHash, seed: match.seed,
    result: {
      winner: h.winner === layout.winner.def ? layout.team.def : layout.team.atk,
      scoreAtk: h.scoreAtk, scoreDef: h.scoreDef, rounds: h.roundNo,
    },
    localSlot: h.localSlot,
    players: view.players.map((p) => ({
      slot: p.slot, name: displayName(match.nameOf(p.slot) ?? '') || 'Player ' + (p.slot + 1),
      team: p.flags & def ? layout.team.def : layout.team.atk, bot: Boolean(p.flags & bot),
      kills: p.kills, deaths: p.deaths,
    })),
  }
}

/** Validates, hashes and signs. The result does not share data with the arguments. */
export async function createReceipt(summary: MatchSummary, reel?: Reel, signer?: Signer): Promise<ReceiptFile> {
  let match: MatchSummary
  let replay: Reel | null
  try {
    match = checkMatch(parseSummaryFields(summary))
    replay = reel ? parseReel(reel) : null
  } catch (error) {
    throw new LedgerError('invalid-match', error)
  }
  const device = signer ?? await deviceSigner()
  const receipt: MatchReceipt = { ...match, reelSha256: replay && await sha256(JSON.stringify(replay)) }
  return {
    format, version, receipt,
    signature: {
      algorithm: device.algorithm, publicKey: device.publicKey, value: hex(await device.sign(signedBytes(receipt))),
    },
    reel: replay,
  }
}

/** The file contents, to be saved as `receiptFileName(file)` with type `application/json`. */
export function exportReceipt(file: ReceiptFile): string {
  const contents = JSON.stringify(file)
  if (utf8(contents).length > maxReceiptBytes) throw new LedgerError('too-large')
  return contents
}

export function receiptFileName(file: ReceiptFile) {
  return 'echo-pier-' + file.receipt.date.slice(0, 19).replace(/[-:]/g, '') + 'Z.json'
}

/**
 * Reads an untrusted file, such as one from `<input type="file">`. It resolves only when the format,
 * the signature and the reel hash are all valid; otherwise it throws a `LedgerError`.
 */
export async function importReceipt(source: Blob | string): Promise<ReceiptFile> {
  if ((typeof source === 'string' ? source.length : source.size) > maxReceiptBytes) throw new LedgerError('too-large')
  const api = subtle()
  let file: ReceiptFile
  try {
    const contents = typeof source === 'string' ? source : await source.text()
    if (typeof source === 'string' && utf8(contents).length > maxReceiptBytes) throw new LedgerError('too-large')
    const value: unknown = JSON.parse(contents)
    const header = value as { format?: unknown; version?: unknown } | null
    if (header?.format === format && Number.isInteger(header.version) && header.version !== version) {
      throw new LedgerError('unsupported-version')
    }
    file = parseFile(value)
  } catch (error) {
    throw error instanceof LedgerError ? error : new LedgerError('invalid-file', error)
  }

  const { algorithm, publicKey, value } = file.signature
  const { key, sign } = algorithms[algorithm]
  let valid: boolean
  try {
    const imported = await api.importKey('raw', unhex(publicKey), key, false, ['verify'])
    valid = await api.verify(sign, imported, unhex(value), signedBytes(file.receipt))
  } catch (error) {
    const unsupported = error instanceof DOMException && error.name === 'NotSupportedError'
    throw new LedgerError(unsupported ? 'unsupported-algorithm' : 'bad-signature', error)
  }
  if (!valid) throw new LedgerError('bad-signature')
  if ((file.reel && await sha256(JSON.stringify(file.reel))) !== file.receipt.reelSha256) throw new LedgerError('bad-reel')
  return file
}
