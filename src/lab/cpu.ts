import { params } from '../game/sim'

/** Canonical Mist Yard seed used for deterministic 3v3 bot simulation benchmarks. */
export const CPU_BENCHMARK_SEED = 0x4d495354
/** Separate seed used exclusively during unmeasured warm-up so measured state is always fresh. */
export const CPU_WARMUP_SEED = 0x4d495355
export const CPU_MAX_WORKERS = 8
export const CPU_DEFAULT_WARMUP_TICKS = 8_192
/** Fixed per-worker simulation ticks targeting ~1 to 6 seconds in optimized WASM. */
export const CPU_DEFAULT_TICKS_PER_WORKER = 786_432
/** Hard fixed upper cap on ticks per worker to keep runs bounded on any hardware. */
export const CPU_MAX_TICKS_PER_WORKER = 2_097_152
/** 32 Hz snapshot cadence at 64 Hz tick rate, matching live host networking. */
export const CPU_SNAPSHOT_STRIDE = 2
/** Periodic state_hash sampling cadence folded into each worker's checkpoint digest. */
export const CPU_HASH_SAMPLE_STRIDE = 4_096
export const CPU_DEFAULT_TIMEOUT_MS = 60_000

const FNV_PRIME = 0x01000193
const PREPARE_PROGRESS_WEIGHT = 0.05
const RUN_PROGRESS_WEIGHT = 0.80
const REPLAY_PROGRESS_WEIGHT = 0.14
const TARGET_PROGRESS_UPDATES = 32

/**
 * JSON-safe report for a bounded parallel Rust/WASM CPU simulation benchmark.
 *
 * Wall-time denominator (`durationMs`):
 * Monotonic elapsed milliseconds (`performance.now()`) measured on the coordinator from
 * releasing the synchronized start barrier (after all workers finish WASM initialization
 * and warm-up) until the final worker finishes its measured tick workload and posts its result.
 * Warm-up time and the post-measurement independent replay verification are excluded from
 * `durationMs`. `ticksPerSecond = ticks / (durationMs / 1000)` and
 * `realtimeMultiple = ticksPerSecond / params.tickRate` (64 Hz).
 */
export interface CpuReport {
  workers: number
  ticks: number
  durationMs: number
  ticksPerSecond: number
  realtimeMultiple: number
  deterministic: boolean
  hashes: string[]
  contentHash: number
  snapshotBytes: number
  events: number
}

export interface WorkerRunResult {
  ticks: number
  finalHash: number
  checkpointDigest: number
  contentHash: number
  snapshotBytes: number
  events: number
  workerDurationMs: number
}

export type CpuWorkerRequest =
  | {
      type: 'prepare'
      workerId: number
      seed: number
      warmupSeed: number
      warmupTicks: number
      ticksPerWorker: number
      snapshotStride: number
      hashSampleStride: number
      progressStride: number
    }
  | {
      type: 'start'
      workerId: number
    }
  | {
      type: 'replay'
      workerId: number
      seed: number
      ticksPerWorker: number
      snapshotStride: number
      hashSampleStride: number
      progressStride: number
    }

export type CpuWorkerResponse =
  | { type: 'ready'; workerId: number; warmupMs: number }
  | { type: 'progress'; workerId: number; completedTicks: number; totalTicks: number }
  | { type: 'done'; workerId: number; result: WorkerRunResult }
  | { type: 'error'; workerId: number; message: string }

export interface CpuWorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: { message?: string; error?: unknown }) => void) | null
  onmessageerror: ((event: unknown) => void) | null
  postMessage(message: unknown): void
  terminate(): void
}

export interface CpuBenchmarkOptions {
  seed?: number
  warmupSeed?: number
  warmupTicks?: number
  ticksPerWorker?: number
  snapshotStride?: number
  hashSampleStride?: number
  timeoutMs?: number
  hardwareConcurrency?: number
  createWorker?: () => CpuWorkerLike
  now?: () => number
}

export type BenchmarkPhase = 'prepare' | 'run' | 'replay' | 'done'

/** Clamps requested worker count to `1 .. min(8, hardwareConcurrency || 2)`. */
export function clampWorkerCount(requested: number, hardwareConcurrency?: number): number {
  const detected =
    hardwareConcurrency !== undefined
      ? hardwareConcurrency
      : typeof navigator !== 'undefined'
        ? navigator.hardwareConcurrency
        : undefined
  const cores =
    typeof detected === 'number' && Number.isFinite(detected) && detected >= 1
      ? Math.floor(detected)
      : 2
  const maxWorkers = Math.max(1, Math.min(CPU_MAX_WORKERS, cores))
  if (typeof requested !== 'number' || Number.isNaN(requested)) return 1
  if (requested === Infinity) return maxWorkers
  if (requested <= 1) return 1
  return Math.min(maxWorkers, Math.floor(requested))
}

/** Clamps a per-worker tick count to `1 .. CPU_MAX_TICKS_PER_WORKER`. */
export function clampTickCount(requested: number): number {
  if (typeof requested !== 'number' || Number.isNaN(requested) || requested <= 1) return 1
  if (requested === Infinity) return CPU_MAX_TICKS_PER_WORKER
  return Math.min(CPU_MAX_TICKS_PER_WORKER, Math.floor(requested))
}

/** Formats an unsigned 32-bit simulation state hash as 8-character lowercase hex. */
export function formatStateHash(hash: number): string {
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** FNV-1a 32-bit mixing helper used to fold periodic `state_hash()` checkpoints. */
export function mixStateHash(acc: number, sample: number): number {
  return Math.imul((acc ^ (sample >>> 0)) >>> 0, FNV_PRIME) >>> 0
}

/**
 * Verifies determinism across all measured workers AND the independent replay.
 * Even for `workers === 1`, comparing against the independent replay guarantees non-vacuous verification.
 */
export function isDeterministic(
  results: readonly WorkerRunResult[],
  replay: WorkerRunResult,
): boolean {
  if (results.length === 0) return false
  const expected = replay
  for (const run of results) {
    if (
      run.ticks !== expected.ticks ||
      (run.finalHash >>> 0) !== (expected.finalHash >>> 0) ||
      (run.checkpointDigest >>> 0) !== (expected.checkpointDigest >>> 0) ||
      (run.contentHash >>> 0) !== (expected.contentHash >>> 0) ||
      run.events !== expected.events ||
      run.snapshotBytes !== expected.snapshotBytes
    ) {
      return false
    }
  }
  return true
}

/**
 * Pure aggregation helper converting completed parallel worker runs, independent replay,
 * and synchronized wall-clock duration into a JSON-safe `CpuReport`.
 *
 * `hashes` contains each measured worker's final state hash followed by the independent
 * replay's final state hash (`hashes.length === workers + 1`).
 */
export function aggregateCpuReport(
  results: readonly WorkerRunResult[],
  replay: WorkerRunResult,
  durationMs: number,
  tickRate: number = params.tickRate,
): CpuReport {
  if (results.length === 0) {
    throw new Error('Cannot aggregate CPU report with zero worker results')
  }
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error(`Invalid benchmark wall-time denominator: ${durationMs}`)
  }
  if (!Number.isFinite(tickRate) || tickRate <= 0) {
    throw new Error(`Invalid simulation tick rate: ${tickRate}`)
  }

  let ticks = 0
  let snapshotBytes = 0
  let events = 0
  const hashes: string[] = []

  for (const run of results) {
    ticks += run.ticks
    snapshotBytes += run.snapshotBytes
    events += run.events
    hashes.push(formatStateHash(run.finalHash))
  }
  hashes.push(formatStateHash(replay.finalHash))

  const ticksPerSecond = ticks / (durationMs / 1000)
  const realtimeMultiple = ticksPerSecond / tickRate

  return {
    workers: results.length,
    ticks,
    durationMs,
    ticksPerSecond,
    realtimeMultiple,
    deterministic: isDeterministic(results, replay),
    hashes,
    contentHash: results[0].contentHash >>> 0,
    snapshotBytes,
    events,
  }
}

/** Pure progress aggregator bounded strictly to `[0, 1]`. */
export function computeBenchmarkProgress(
  phase: BenchmarkPhase,
  readyCount: number,
  totalWorkers: number,
  workerCompletedTicks: readonly number[],
  ticksPerWorker: number,
  replayCompletedTicks: number,
): number {
  if (phase === 'done') return 1
  const safeWorkers = Math.max(1, totalWorkers)
  const safeTicks = Math.max(1, ticksPerWorker)

  if (phase === 'prepare') {
    const frac = Math.max(0, Math.min(1, readyCount / safeWorkers))
    return frac * PREPARE_PROGRESS_WEIGHT
  }

  if (phase === 'run') {
    let completed = 0
    for (let i = 0; i < safeWorkers; i++) {
      completed += Math.max(0, Math.min(safeTicks, workerCompletedTicks[i] ?? 0))
    }
    const frac = Math.max(0, Math.min(1, completed / (safeWorkers * safeTicks)))
    return PREPARE_PROGRESS_WEIGHT + frac * RUN_PROGRESS_WEIGHT
  }

  const replayFrac = Math.max(0, Math.min(1, replayCompletedTicks / safeTicks))
  return PREPARE_PROGRESS_WEIGHT + RUN_PROGRESS_WEIGHT + replayFrac * REPLAY_PROGRESS_WEIGHT
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  const error = new Error(reason !== undefined ? String(reason) : 'CPU benchmark aborted')
  error.name = 'AbortError'
  return error
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff
}

function isValidWorkerResult(value: unknown, expectedTicks: number): value is WorkerRunResult {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.ticks === expectedTicks &&
    isUint32(candidate.finalHash) &&
    isUint32(candidate.checkpointDigest) &&
    isUint32(candidate.contentHash) &&
    isNonNegativeInt(candidate.snapshotBytes) &&
    isNonNegativeInt(candidate.events) &&
    typeof candidate.workerDurationMs === 'number' &&
    Number.isFinite(candidate.workerDurationMs) &&
    candidate.workerDurationMs >= 0
  )
}

function defaultCreateWorker(): CpuWorkerLike {
  if (typeof Worker !== 'function') {
    throw new Error('Web Workers are unavailable in this runtime')
  }
  return new Worker(new URL('./cpu.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as CpuWorkerLike
}

/**
 * Runs a bounded parallel Rust/WASM 3v3 bot simulation benchmark across `1..min(8, hardwareConcurrency||2)`
 * Web Workers using the real `LocalSim` engine, with separate warm-up, a synchronized start barrier,
 * and an independent replay determinism verification (even for `count = 1`).
 */
export function runCpuBenchmark(
  count: number,
  signal?: AbortSignal,
  progress?: (p: number) => void,
  options?: CpuBenchmarkOptions,
): Promise<CpuReport> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason))
  }

  const workersCount = clampWorkerCount(count, options?.hardwareConcurrency)
  const seed = (options?.seed ?? CPU_BENCHMARK_SEED) >>> 0
  const warmupSeed = (options?.warmupSeed ?? CPU_WARMUP_SEED) >>> 0
  const ticksPerWorker = clampTickCount(options?.ticksPerWorker ?? CPU_DEFAULT_TICKS_PER_WORKER)
  const warmupTicks =
    options?.warmupTicks !== undefined
      ? Math.max(0, Math.min(CPU_MAX_TICKS_PER_WORKER, Math.floor(options.warmupTicks)))
      : CPU_DEFAULT_WARMUP_TICKS
  const snapshotStride = Math.max(1, Math.floor(options?.snapshotStride ?? CPU_SNAPSHOT_STRIDE))
  const hashSampleStride = Math.max(1, Math.floor(options?.hashSampleStride ?? CPU_HASH_SAMPLE_STRIDE))
  const timeoutMs =
    options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : CPU_DEFAULT_TIMEOUT_MS
  const progressStride = Math.max(1, Math.floor(ticksPerWorker / TARGET_PROGRESS_UPDATES))
  const createWorker = options?.createWorker ?? defaultCreateWorker
  const now = options?.now ?? (() => performance.now())

  return new Promise<CpuReport>((resolve, reject) => {
    const activeWorkers = new Set<CpuWorkerLike>()
    const pool: CpuWorkerLike[] = []
    const workerCompletedTicks = new Array<number>(workersCount).fill(0)
    const workerReady = new Array<boolean>(workersCount).fill(false)
    const workerResults = new Array<WorkerRunResult | undefined>(workersCount)
    let readyCount = 0
    let doneCount = 0
    let replayCompletedTicks = 0
    let phase: BenchmarkPhase = 'prepare'
    let wallStartMs = 0
    let wallDurationMs = 0
    let lastReportedProgress = -1
    let settled = false

    const terminateWorker = (worker: CpuWorkerLike) => {
      activeWorkers.delete(worker)
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      try {
        worker.terminate()
      } catch {
        // Ignore teardown errors during cleanup.
      }
    }

    const terminateAll = () => {
      for (const worker of Array.from(activeWorkers)) {
        terminateWorker(worker)
      }
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined

    const cleanup = () => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle)
        timeoutHandle = undefined
      }
      signal?.removeEventListener('abort', onAbort)
      terminateAll()
    }

    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error instanceof Error ? error : new Error(String(error)))
    }

    const succeed = (report: CpuReport) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(report)
    }

    const emitProgress = (value: number) => {
      if (settled || !progress) return
      const clamped = Math.max(0, Math.min(1, value))
      if (clamped <= lastReportedProgress) return
      lastReportedProgress = clamped
      try {
        progress(clamped)
      } catch (error) {
        fail(error)
      }
    }

    const onAbort = () => {
      fail(createAbortError(signal?.reason))
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) {
        onAbort()
        return
      }
    }

    timeoutHandle = setTimeout(() => {
      fail(new Error(`CPU benchmark timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const attachWorkerErrorHandlers = (worker: CpuWorkerLike, label: string) => {
      worker.onerror = (event) => {
        const detail =
          event?.message ||
          (event?.error instanceof Error ? event.error.message : undefined) ||
          'Unknown worker error'
        fail(new Error(`${label} failed: ${detail}`))
      }
      worker.onmessageerror = () => {
        fail(new Error(`${label} message deserialization failed`))
      }
    }

    const launchIndependentReplay = () => {
      if (settled) return
      phase = 'replay'
      emitProgress(
        computeBenchmarkProgress(
          phase,
          readyCount,
          workersCount,
          workerCompletedTicks,
          ticksPerWorker,
          replayCompletedTicks,
        ),
      )
      if (settled) return

      let replayWorker: CpuWorkerLike
      try {
        replayWorker = createWorker()
      } catch (error) {
        fail(error)
        return
      }
      activeWorkers.add(replayWorker)
      attachWorkerErrorHandlers(replayWorker, 'Replay worker')

      const replayId = workersCount
      replayWorker.onmessage = (event) => {
        if (settled) return
        const msg = event?.data as CpuWorkerResponse | null | undefined
        if (!msg || typeof msg !== 'object' || msg.workerId !== replayId) {
          fail(new Error('Replay worker returned an invalid message'))
          return
        }
        if (msg.type === 'error') {
          fail(new Error(`Replay worker error: ${msg.message}`))
          return
        }
        if (msg.type === 'progress') {
          if (
            typeof msg.completedTicks !== 'number' ||
            !Number.isFinite(msg.completedTicks) ||
            msg.completedTicks < 0
          ) {
            fail(new Error('Replay worker reported invalid progress'))
            return
          }
          replayCompletedTicks = Math.max(replayCompletedTicks, msg.completedTicks)
          emitProgress(
            computeBenchmarkProgress(
              'replay',
              readyCount,
              workersCount,
              workerCompletedTicks,
              ticksPerWorker,
              replayCompletedTicks,
            ),
          )
          return
        }
        if (msg.type === 'done') {
          if (!isValidWorkerResult(msg.result, ticksPerWorker)) {
            fail(new Error('Replay worker returned an invalid result payload'))
            return
          }
          terminateWorker(replayWorker)
          try {
            const completedResults = workerResults as WorkerRunResult[]
            const report = aggregateCpuReport(
              completedResults,
              msg.result,
              wallDurationMs,
              params.tickRate,
            )
            phase = 'done'
            emitProgress(1)
            succeed(report)
          } catch (error) {
            fail(error)
          }
          return
        }
        fail(
          new Error(
            `Replay worker sent unexpected message type: ${String((msg as { type?: unknown }).type)}`,
          ),
        )
      }

      try {
        replayWorker.postMessage({
          type: 'replay',
          workerId: replayId,
          seed,
          ticksPerWorker,
          snapshotStride,
          hashSampleStride,
          progressStride,
        } satisfies CpuWorkerRequest)
      } catch (error) {
        fail(error)
      }
    }

    const releaseStartBarrier = () => {
      if (settled) return
      phase = 'run'
      emitProgress(
        computeBenchmarkProgress(
          'prepare',
          workersCount,
          workersCount,
          workerCompletedTicks,
          ticksPerWorker,
          0,
        ),
      )
      if (settled) return
      wallStartMs = now()
      try {
        for (let workerId = 0; workerId < workersCount; workerId++) {
          pool[workerId].postMessage({ type: 'start', workerId } satisfies CpuWorkerRequest)
        }
      } catch (error) {
        fail(error)
      }
    }

    emitProgress(0)
    if (settled) return

    try {
      for (let workerId = 0; workerId < workersCount; workerId++) {
        const worker = createWorker()
        activeWorkers.add(worker)
        pool.push(worker)
        attachWorkerErrorHandlers(worker, `Worker ${workerId}`)

        worker.onmessage = (event) => {
          if (settled) return
          const msg = event?.data as CpuWorkerResponse | null | undefined
          if (!msg || typeof msg !== 'object' || msg.workerId !== workerId) {
            fail(new Error(`Worker ${workerId} returned an invalid message`))
            return
          }
          if (msg.type === 'error') {
            fail(new Error(`Worker ${workerId} error: ${msg.message}`))
            return
          }
          if (msg.type === 'ready') {
            if (phase !== 'prepare' || workerReady[workerId]) {
              fail(new Error(`Worker ${workerId} sent unexpected ready signal`))
              return
            }
            if (typeof msg.warmupMs !== 'number' || !Number.isFinite(msg.warmupMs) || msg.warmupMs < 0) {
              fail(new Error(`Worker ${workerId} reported invalid warm-up duration`))
              return
            }
            workerReady[workerId] = true
            readyCount++
            emitProgress(
              computeBenchmarkProgress(
                'prepare',
                readyCount,
                workersCount,
                workerCompletedTicks,
                ticksPerWorker,
                0,
              ),
            )
            if (readyCount === workersCount) {
              releaseStartBarrier()
            }
            return
          }
          if (msg.type === 'progress') {
            if (phase !== 'run') {
              fail(new Error(`Worker ${workerId} reported progress outside run phase`))
              return
            }
            if (
              typeof msg.completedTicks !== 'number' ||
              !Number.isFinite(msg.completedTicks) ||
              msg.completedTicks < 0
            ) {
              fail(new Error(`Worker ${workerId} reported invalid progress`))
              return
            }
            workerCompletedTicks[workerId] = Math.max(
              workerCompletedTicks[workerId],
              msg.completedTicks,
            )
            emitProgress(
              computeBenchmarkProgress(
                'run',
                readyCount,
                workersCount,
                workerCompletedTicks,
                ticksPerWorker,
                0,
              ),
            )
            return
          }
          if (msg.type === 'done') {
            if (phase !== 'run' || workerResults[workerId] !== undefined) {
              fail(new Error(`Worker ${workerId} sent unexpected done signal`))
              return
            }
            if (!isValidWorkerResult(msg.result, ticksPerWorker)) {
              fail(new Error(`Worker ${workerId} returned an invalid result payload`))
              return
            }
            workerResults[workerId] = msg.result
            workerCompletedTicks[workerId] = ticksPerWorker
            doneCount++
            emitProgress(
              computeBenchmarkProgress(
                'run',
                readyCount,
                workersCount,
                workerCompletedTicks,
                ticksPerWorker,
                0,
              ),
            )
            if (doneCount === workersCount) {
              wallDurationMs = Math.max(now() - wallStartMs, Number.EPSILON)
              terminateAll()
              if (!settled) launchIndependentReplay()
            }
            return
          }
          fail(
            new Error(
              `Worker ${workerId} sent unexpected message type: ${String((msg as { type?: unknown }).type)}`,
            ),
          )
        }
      }

      for (let workerId = 0; workerId < workersCount; workerId++) {
        pool[workerId].postMessage({
          type: 'prepare',
          workerId,
          seed,
          warmupSeed,
          warmupTicks,
          ticksPerWorker,
          snapshotStride,
          hashSampleStride,
          progressStride,
        } satisfies CpuWorkerRequest)
      }
    } catch (error) {
      fail(error)
    }
  })
}
