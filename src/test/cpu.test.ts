import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { initSync } from '../game/pkg/cs_core.js'
import { params } from '../game/sim'
import {
  aggregateCpuReport,
  clampTickCount,
  clampWorkerCount,
  computeBenchmarkProgress,
  CPU_BENCHMARK_SEED,
  CPU_MAX_TICKS_PER_WORKER,
  CPU_MAX_WORKERS,
  formatStateHash,
  isDeterministic,
  mixStateHash,
  runCpuBenchmark,
} from '../lab/cpu'
import type { CpuReport, CpuWorkerLike, CpuWorkerRequest, CpuWorkerResponse, WorkerRunResult } from '../lab/cpu'
import { createCpuWorkerHandler, runBotWorkload } from '../lab/cpu.worker'

initSync({ module: readFileSync(new URL('../game/pkg/cs_core_bg.wasm', import.meta.url)) })

interface TrackedWorker extends CpuWorkerLike {
  readonly terminated: boolean
  readonly received: CpuWorkerRequest[]
}

function createInProcessWasmWorker(
  tracker: TrackedWorker[],
  hooks?: {
    delayMs?: number
    onMessage?: (worker: TrackedWorker, msg: CpuWorkerRequest, next: () => void) => void
    transformResponse?: (workerIndex: number, msg: CpuWorkerResponse) => CpuWorkerResponse
  },
): CpuWorkerLike {
  const index = tracker.length
  let terminated = false
  const received: CpuWorkerRequest[] = []
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const schedule = (fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!terminated) fn()
    }, hooks?.delayMs ?? 0)
    timers.add(timer)
  }

  const handler = createCpuWorkerHandler((rawResponse) => {
    schedule(() => {
      if (terminated) return
      const response = hooks?.transformResponse ? hooks.transformResponse(index, rawResponse) : rawResponse
      worker.onmessage?.({ data: response })
    })
  })

  const worker: TrackedWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    get terminated() {
      return terminated
    },
    get received() {
      return received
    },
    postMessage(message: unknown) {
      if (terminated) return
      const request = message as CpuWorkerRequest
      received.push(request)
      const dispatch = () => {
        schedule(() => {
          void handler.handleMessage(request)
        })
      }
      if (hooks?.onMessage) hooks.onMessage(worker, request, dispatch)
      else dispatch()
    },
    terminate() {
      if (terminated) return
      terminated = true
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      handler.dispose()
    },
  }

  tracker.push(worker)
  return worker
}

function sampleResult(patch: Partial<WorkerRunResult> = {}): WorkerRunResult {
  return {
    ticks: 1000,
    finalHash: 0x0abc1234,
    checkpointDigest: 0x11223344,
    contentHash: 275329399,
    snapshotBytes: 92_000,
    events: 105,
    workerDurationMs: 12.5,
    ...patch,
  }
}

describe('cpu benchmark pure helpers', () => {
  it('clamps worker counts to 1..min(8, hardwareConcurrency||2)', () => {
    expect(clampWorkerCount(0, 8)).toBe(1)
    expect(clampWorkerCount(-5, 8)).toBe(1)
    expect(clampWorkerCount(Number.NaN, 8)).toBe(1)
    expect(clampWorkerCount(-Infinity, 8)).toBe(1)
    expect(clampWorkerCount(3.9, 8)).toBe(3)
    expect(clampWorkerCount(16, 4)).toBe(4)
    expect(clampWorkerCount(16, 16)).toBe(CPU_MAX_WORKERS)
    expect(clampWorkerCount(Infinity, 12)).toBe(CPU_MAX_WORKERS)
    expect(clampWorkerCount(Infinity, 3)).toBe(3)
    expect(clampWorkerCount(4, 0)).toBe(2)
    expect(clampWorkerCount(4, Number.NaN)).toBe(2)
    expect(clampWorkerCount(4, 1)).toBe(1)

    vi.stubGlobal('navigator', {})
    try {
      expect(clampWorkerCount(4)).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('clamps tick counts to 1..CPU_MAX_TICKS_PER_WORKER', () => {
    expect(clampTickCount(0)).toBe(1)
    expect(clampTickCount(-10)).toBe(1)
    expect(clampTickCount(Number.NaN)).toBe(1)
    expect(clampTickCount(128.7)).toBe(128)
    expect(clampTickCount(CPU_MAX_TICKS_PER_WORKER + 10_000)).toBe(CPU_MAX_TICKS_PER_WORKER)
    expect(clampTickCount(Infinity)).toBe(CPU_MAX_TICKS_PER_WORKER)
  })

  it('formats unsigned 32-bit state hashes and mixes checkpoints deterministically', () => {
    expect(formatStateHash(0)).toBe('00000000')
    expect(formatStateHash(0x0abc1234)).toBe('0abc1234')
    expect(formatStateHash(-1)).toBe('ffffffff')
    const mixedA = mixStateHash(0x811c9dc5, 0x12345678)
    const mixedB = mixStateHash(0x811c9dc5, 0x12345678)
    expect(mixedA).toBe(mixedB)
    expect(mixedA).toBeGreaterThanOrEqual(0)
    expect(mixedA).toBeLessThanOrEqual(0xffffffff)
  })

  it('aggregates metrics accurately and verifies determinism against independent replay', () => {
    const w0 = sampleResult()
    const w1 = sampleResult()
    const replay = sampleResult()
    const report = aggregateCpuReport([w0, w1], replay, 250, 64)

    expect(report).toEqual({
      workers: 2,
      ticks: 2000,
      durationMs: 250,
      ticksPerSecond: 8000,
      realtimeMultiple: 125,
      deterministic: true,
      hashes: ['0abc1234', '0abc1234', '0abc1234'],
      contentHash: 275329399,
      snapshotBytes: 184_000,
      events: 210,
    })
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)

    expect(isDeterministic([w0], sampleResult({ finalHash: 0xdeadbeef }))).toBe(false)
    expect(isDeterministic([w0], sampleResult({ checkpointDigest: 0xdeadbeef }))).toBe(false)
    expect(isDeterministic([w0], sampleResult({ contentHash: 1 }))).toBe(false)
    expect(isDeterministic([w0], sampleResult({ events: 999 }))).toBe(false)
    expect(isDeterministic([w0], sampleResult({ snapshotBytes: 123 }))).toBe(false)
    expect(isDeterministic([], replay)).toBe(false)

    expect(() => aggregateCpuReport([], replay, 100)).toThrow()
    expect(() => aggregateCpuReport([w0], replay, 0)).toThrow()
    expect(() => aggregateCpuReport([w0], replay, Number.NaN)).toThrow()
    expect(() => aggregateCpuReport([w0], replay, 100, 0)).toThrow()
  })

  it('bounds progress cleanly across phases in [0, 1]', () => {
    const p0 = computeBenchmarkProgress('prepare', 0, 2, [0, 0], 100, 0)
    const p1 = computeBenchmarkProgress('prepare', 2, 2, [0, 0], 100, 0)
    const p2 = computeBenchmarkProgress('run', 2, 2, [50, 50], 100, 0)
    const p3 = computeBenchmarkProgress('run', 2, 2, [100, 100], 100, 0)
    const p4 = computeBenchmarkProgress('replay', 2, 2, [100, 100], 100, 50)
    const p5 = computeBenchmarkProgress('done', 2, 2, [100, 100], 100, 100)

    const observed = [p0, p1, p2, p3, p4, p5]
    const expected = [0, 0.05, 0.45, 0.85, 0.92, 1]
    observed.forEach((p, idx) => {
      expect(p).toBeCloseTo(expected[idx], 10)
      expect(p).toBeGreaterThanOrEqual(0)
      expect(p).toBeLessThanOrEqual(1)
    })
  })
})

describe('real Rust/WASM 6-bot simulation workload', () => {
  it('runs deterministic 6-bot online ticks with events, snapshots, and state hashes', async () => {
    const a = await runBotWorkload(CPU_BENCHMARK_SEED, 2_048, 2, 512)
    const b = await runBotWorkload(CPU_BENCHMARK_SEED, 2_048, 2, 512)
    const otherSeed = await runBotWorkload(CPU_BENCHMARK_SEED + 1, 2_048, 2, 512)

    expect(a.ticks).toBe(2_048)
    expect(a.events).toBeGreaterThan(0)
    expect(a.snapshotBytes).toBeGreaterThan(0)
    expect(a.contentHash).toBeGreaterThan(0)
    expect(a.finalHash).toBe(b.finalHash)
    expect(a.checkpointDigest).toBe(b.checkpointDigest)
    expect(a.events).toBe(b.events)
    expect(a.snapshotBytes).toBe(b.snapshotBytes)
    expect(a.contentHash).toBe(b.contentHash)
    expect(a.finalHash).not.toBe(otherSeed.finalHash)
  })
})

describe('runCpuBenchmark orchestration', () => {
  it('matches the exact exported API signature and verifies independent replay even for count=1', async () => {
    const apiCheck: (
      count: number,
      signal: AbortSignal,
      progress: (p: number) => void,
    ) => Promise<CpuReport> = runCpuBenchmark
    expect(typeof apiCheck).toBe('function')

    const workers: TrackedWorker[] = []
    const progressValues: number[] = []
    const controller = new AbortController()

    const report = await runCpuBenchmark(
      1,
      controller.signal,
      (p) => progressValues.push(p),
      {
        hardwareConcurrency: 4,
        warmupTicks: 256,
        ticksPerWorker: 1_024,
        hashSampleStride: 256,
        createWorker: () => createInProcessWasmWorker(workers),
      },
    )

    // 1 measured worker + 1 separate independent replay worker
    expect(workers).toHaveLength(2)
    expect(workers.every((w) => w.terminated)).toBe(true)
    expect(workers[0].received.map((m) => m.type)).toEqual(['prepare', 'start'])
    expect(workers[1].received.map((m) => m.type)).toEqual(['replay'])

    expect(report.workers).toBe(1)
    expect(report.ticks).toBe(1_024)
    expect(report.durationMs).toBeGreaterThan(0)
    expect(report.ticksPerSecond).toBeCloseTo(report.ticks / (report.durationMs / 1000), 6)
    expect(report.realtimeMultiple).toBeCloseTo(report.ticksPerSecond / params.tickRate, 6)
    expect(report.deterministic).toBe(true)
    expect(report.hashes).toHaveLength(2)
    expect(report.hashes[0]).toBe(report.hashes[1])
    expect(report.hashes[0]).toMatch(/^[0-9a-f]{8}$/)
    expect(report.contentHash).toBeGreaterThan(0)
    expect(report.snapshotBytes).toBeGreaterThan(0)
    expect(report.events).toBeGreaterThan(0)
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)

    expect(progressValues[0]).toBe(0)
    expect(progressValues[progressValues.length - 1]).toBe(1)
    for (let i = 1; i < progressValues.length; i++) {
      expect(progressValues[i]).toBeGreaterThanOrEqual(progressValues[i - 1])
      expect(progressValues[i]).toBeLessThanOrEqual(1)
    }
  })

  it('enforces start barrier across multiple workers and excludes warm-up & replay from wall durationMs', async () => {
    const workers: TrackedWorker[] = []
    const timeline: string[] = []
    let fakeClock = 1_000
    let readySeen = 0

    const report = await runCpuBenchmark(
      12,
      new AbortController().signal,
      () => {},
      {
        hardwareConcurrency: 3,
        warmupTicks: 128,
        ticksPerWorker: 512,
        hashSampleStride: 256,
        now: () => fakeClock,
        createWorker: () =>
          createInProcessWasmWorker(workers, {
            onMessage(_worker, msg, next) {
              if (msg.type === 'prepare') {
                timeline.push(`prepare:${msg.workerId}`)
                // Warm-up advances clock before start barrier
                fakeClock += 200
              } else if (msg.type === 'start') {
                expect(readySeen).toBe(3)
                timeline.push(`start:${msg.workerId}`)
                // Measured work advances clock inside barrier window
                if (msg.workerId === 2) fakeClock += 500
              } else if (msg.type === 'replay') {
                timeline.push('replay')
                // Replay advances clock after measured window ends
                fakeClock += 900
              }
              next()
            },
            transformResponse(_idx, response) {
              if (response.type === 'ready') readySeen++
              return response
            },
          }),
      },
    )

    // Requested 12 workers, clamped to hardwareConcurrency=3 (+1 replay = 4 total workers)
    expect(report.workers).toBe(3)
    expect(workers).toHaveLength(4)
    expect(workers.every((w) => w.terminated)).toBe(true)
    expect(report.ticks).toBe(3 * 512)
    expect(report.durationMs).toBe(500)
    expect(report.ticksPerSecond).toBeCloseTo((3 * 512) / 0.5, 6)
    expect(report.realtimeMultiple).toBeCloseTo(report.ticksPerSecond / params.tickRate, 6)
    expect(report.deterministic).toBe(true)
    expect(report.hashes).toHaveLength(4)
    expect(new Set(report.hashes).size).toBe(1)

    const firstStartIndex = timeline.indexOf('start:0')
    expect(firstStartIndex).toBeGreaterThanOrEqual(3)
    expect(timeline.slice(0, 3)).toEqual(['prepare:0', 'prepare:1', 'prepare:2'])
    expect(timeline[timeline.length - 1]).toBe('replay')
  })

  it('flags deterministic=false when independent replay disagrees even for count=1', async () => {
    const workers: TrackedWorker[] = []
    const report = await runCpuBenchmark(
      1,
      new AbortController().signal,
      () => {},
      {
        hardwareConcurrency: 2,
        warmupTicks: 64,
        ticksPerWorker: 256,
        createWorker: () =>
          createInProcessWasmWorker(workers, {
            transformResponse(index, msg) {
              if (index === 1 && msg.type === 'done') {
                return {
                  ...msg,
                  result: { ...msg.result, finalHash: (msg.result.finalHash ^ 0x1) >>> 0 },
                }
              }
              return msg
            },
          }),
      },
    )

    expect(report.workers).toBe(1)
    expect(report.deterministic).toBe(false)
    expect(report.hashes).toHaveLength(2)
    expect(report.hashes[0]).not.toBe(report.hashes[1])
    expect(workers.every((w) => w.terminated)).toBe(true)
  })

  it('rejects immediately on pre-aborted signal without spawning workers', async () => {
    const controller = new AbortController()
    controller.abort()
    let spawned = 0
    const progressCalls: number[] = []

    await expect(
      runCpuBenchmark(4, controller.signal, (p) => progressCalls.push(p), {
        createWorker: () => {
          spawned++
          return createInProcessWasmWorker([])
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(spawned).toBe(0)
    expect(progressCalls).toEqual([])
  })

  it('terminates all workers immediately on mid-run abort', async () => {
    const workers: TrackedWorker[] = []
    const controller = new AbortController()

    const pending = runCpuBenchmark(2, controller.signal, () => {}, {
      hardwareConcurrency: 4,
      warmupTicks: 64,
      ticksPerWorker: 512,
      createWorker: () => {
        const stalled: TrackedWorker = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          terminated: false,
          received: [],
          postMessage(msg: unknown) {
            this.received.push(msg as CpuWorkerRequest)
          },
          terminate() {
            ;(this as { terminated: boolean }).terminated = true
          },
        }
        workers.push(stalled)
        return stalled
      },
    })

    expect(workers).toHaveLength(2)
    expect(workers.every((w) => !w.terminated)).toBe(true)

    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(workers.every((w) => w.terminated)).toBe(true)
  })

  it('auto-terminates all workers and rejects on timeout', async () => {
    const workers: TrackedWorker[] = []

    const pending = runCpuBenchmark(2, new AbortController().signal, () => {}, {
      hardwareConcurrency: 4,
      timeoutMs: 30,
      createWorker: () => {
        const stalled: TrackedWorker = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          terminated: false,
          received: [],
          postMessage(msg: unknown) {
            this.received.push(msg as CpuWorkerRequest)
          },
          terminate() {
            ;(this as { terminated: boolean }).terminated = true
          },
        }
        workers.push(stalled)
        return stalled
      },
    })

    await expect(pending).rejects.toThrow(/timed out/i)
    expect(workers).toHaveLength(2)
    expect(workers.every((w) => w.terminated)).toBe(true)
  })

  it('auto-terminates all workers on worker error, messageerror, and protocol errors', async () => {
    for (const mode of ['onerror', 'onmessageerror', 'bad-message'] as const) {
      const workers: TrackedWorker[] = []
      const pending = runCpuBenchmark(2, new AbortController().signal, () => {}, {
        hardwareConcurrency: 4,
        createWorker: () => {
          const id = workers.length
          const mock: TrackedWorker = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            terminated: false,
            received: [],
            postMessage(msg: unknown) {
              this.received.push(msg as CpuWorkerRequest)
              if (id === 1) {
                setTimeout(() => {
                  if (this.terminated) return
                  if (mode === 'onerror') this.onerror?.({ message: 'boom' })
                  else if (mode === 'onmessageerror') this.onmessageerror?.({})
                  else this.onmessage?.({ data: { type: 'bogus', workerId: id } })
                }, 0)
              }
            },
            terminate() {
              ;(this as { terminated: boolean }).terminated = true
            },
          }
          workers.push(mock)
          return mock
        },
      })

      await expect(pending).rejects.toThrow()
      expect(workers).toHaveLength(2)
      expect(workers.every((w) => w.terminated)).toBe(true)
    }
  })
})
