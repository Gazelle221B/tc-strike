import { layout } from '../game/layout'
import type { LocalSim } from '../game/sim'
import { botMatch as createBotMatch, botSlots } from './bots'
import type { CpuWorkerRequest, CpuWorkerResponse, WorkerRunResult } from './cpu'

const FNV_OFFSET_BASIS = 0x811c9dc5
const FNV_PRIME = 0x01000193

interface PreparedSession {
  workerId: number
  sim: LocalSim
  ticksPerWorker: number
  snapshotStride: number
  hashSampleStride: number
  progressStride: number
}

interface WorkerScopeLike {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage(message: unknown): void
}

function mixHash32(acc: number, sample: number): number {
  let h = (acc ^ (sample >>> 0)) >>> 0
  h = Math.imul(h, FNV_PRIME) >>> 0
  return h
}

export function stepBotMatch(
  sim: LocalSim,
  ticks: number,
  snapshotStride: number,
  hashSampleStride: number,
  onProgress?: (completedTicks: number) => void,
  progressStride = 0,
): WorkerRunResult {
  const { game } = sim
  const contentHash = game.content_hash() >>> 0
  const eventSize = layout.event.size
  const startedAt = performance.now()
  let events = 0
  let snapshotBytes = 0
  let checkpointDigest = FNV_OFFSET_BASIS >>> 0
  let snapshotSlot = 0

  for (let t = 1; t <= ticks; t++) {
    game.tick()
    const eventBytes = game.take_events()
    if (eventBytes.byteLength % eventSize !== 0) {
      throw new Error(`Unexpected event byte length: ${eventBytes.byteLength}`)
    }
    events += eventBytes.byteLength / eventSize

    if (snapshotStride > 0 && t % snapshotStride === 0) {
      const snapshot = game.snapshot(snapshotSlot)
      snapshotBytes += snapshot.byteLength
      snapshotSlot = (snapshotSlot + 1) % botSlots
    }

    if (hashSampleStride > 0 && t % hashSampleStride === 0) {
      checkpointDigest = mixHash32(checkpointDigest, game.state_hash())
    }

    if (onProgress && progressStride > 0 && t < ticks && t % progressStride === 0) {
      onProgress(t)
    }
  }

  const finalHash = game.state_hash() >>> 0
  checkpointDigest = mixHash32(checkpointDigest, finalHash)
  const workerDurationMs = Math.max(performance.now() - startedAt, 0)

  return {
    ticks,
    finalHash,
    checkpointDigest,
    contentHash,
    snapshotBytes,
    events,
    workerDurationMs,
  }
}

export async function runBotWorkload(
  seed: number,
  ticks: number,
  snapshotStride: number,
  hashSampleStride: number,
  onProgress?: (completedTicks: number) => void,
  progressStride = 0,
): Promise<WorkerRunResult> {
  const sim = await createBotMatch(seed)
  try {
    return stepBotMatch(sim, ticks, snapshotStride, hashSampleStride, onProgress, progressStride)
  } finally {
    sim.game.free()
  }
}

export function createCpuWorkerHandler(post: (message: CpuWorkerResponse) => void) {
  let prepared: PreparedSession | null = null

  const releasePrepared = () => {
    if (prepared) {
      prepared.sim.game.free()
      prepared = null
    }
  }

  const handleMessage = async (raw: unknown): Promise<void> => {
    const message = raw as CpuWorkerRequest | null | undefined
    const workerId = typeof message?.workerId === 'number' ? message.workerId : -1

    try {
      if (!message || typeof message !== 'object') {
        throw new Error('Invalid worker request payload')
      }

      if (message.type === 'prepare') {
        releasePrepared()
        const warmupStart = performance.now()
        if (message.warmupTicks > 0) {
          await runBotWorkload(
            message.warmupSeed,
            message.warmupTicks,
            message.snapshotStride,
            message.hashSampleStride,
          )
        }
        const warmupMs = Math.max(performance.now() - warmupStart, 0)
        const sim = await createBotMatch(message.seed)
        prepared = {
          workerId: message.workerId,
          sim,
          ticksPerWorker: message.ticksPerWorker,
          snapshotStride: message.snapshotStride,
          hashSampleStride: message.hashSampleStride,
          progressStride: message.progressStride,
        }
        post({ type: 'ready', workerId: message.workerId, warmupMs })
        return
      }

      if (message.type === 'start') {
        const session = prepared
        if (!session || session.workerId !== message.workerId) {
          throw new Error(`Worker ${message.workerId} received start before prepare`)
        }
        prepared = null
        try {
          const result = stepBotMatch(
            session.sim,
            session.ticksPerWorker,
            session.snapshotStride,
            session.hashSampleStride,
            (completedTicks) => {
              post({
                type: 'progress',
                workerId: session.workerId,
                completedTicks,
                totalTicks: session.ticksPerWorker,
              })
            },
            session.progressStride,
          )
          post({ type: 'done', workerId: session.workerId, result })
        } finally {
          session.sim.game.free()
        }
        return
      }

      if (message.type === 'replay') {
        releasePrepared()
        const result = await runBotWorkload(
          message.seed,
          message.ticksPerWorker,
          message.snapshotStride,
          message.hashSampleStride,
          (completedTicks) => {
            post({
              type: 'progress',
              workerId: message.workerId,
              completedTicks,
              totalTicks: message.ticksPerWorker,
            })
          },
          message.progressStride,
        )
        post({ type: 'done', workerId: message.workerId, result })
        return
      }

      throw new Error(`Unsupported worker request type: ${String((message as { type?: unknown }).type)}`)
    } catch (error) {
      releasePrepared()
      post({
        type: 'error',
        workerId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { handleMessage, dispose: releasePrepared }
}

const isDedicatedWorker =
  typeof globalThis !== 'undefined' &&
  typeof (globalThis as { window?: unknown }).window === 'undefined' &&
  typeof (globalThis as { postMessage?: unknown }).postMessage === 'function'

if (isDedicatedWorker) {
  const scope = globalThis as unknown as WorkerScopeLike
  const handler = createCpuWorkerHandler((message) => scope.postMessage(message))
  scope.onmessage = (event) => {
    void handler.handleMessage(event.data)
  }
}
