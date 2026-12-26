import type { GameEvent, Vec3 } from '../game/layout'
import { params } from '../game/sim'
import type { GameRenderer, ShotCamera } from '../render/renderer'
import type { FieldVisual } from '../render/field'
import { actorAim, advance, benchSeed, botMatch, emptyShots, tickMs } from './arena'
import { distribution } from './timing'
import { formatStateHash, mixStateHash } from './cpu'

export type Method = 'mesh' | 'sdf'
export const route = ['Mid', 'East long', 'A site', 'West tunnel'] as const
export const framesPerCut = 144
export const measuredFrames = framesPerCut * route.length
const warmupFrames = 60
const stepsPerFrame = 2
const gpuStride = 6
const preRoll = params.tickRate * params.round.buySec
const mint = '#56f2d2'
const coral = '#ff6344'

/** The same staged effects are composited over a deterministic, independent 3v3 game on both passes. */
export function flight(index: number, still = false) {
  const cut = Math.floor(index / framesPerCut) % route.length
  const t = still ? .45 : (index % framesPerCut) / (framesPerCut - 1)
  const sweep = t * t * (3 - 2 * t)
  const phase = (offset: number, period: number) => ((index + offset) % period) / period
  // Each shot stays inside the actual passable lane. Distant and close fields stress different step budgets.
  const positions: [number, number, number, number, number, number][] = [
    [1.8 - .48 * sweep, 2.8 - 1.25 * sweep, 11.5 - 6 * sweep, 2, -3.65, -1],
    [23.2 + 1.55 * sweep, 2.1 + 1.25 * sweep, 11.9 - 8 * sweep, 24.3, -3.85, -1],
    [16.8 + 6.05 * sweep, 3.25 - 1.6 * sweep, -21.45 + sweep, 21.55, -10.15, 1],
    [-19 - 2 * sweep, 2.2 - .85 * sweep, 14 - 8.7 * sweep, -20, .55, -1],
  ]
  const [x, y, z, cx, cz, sign] = positions[cut]
  const camera: ShotCamera = { eye: [x, y, z], target: [cx, 1.05, cz], fov: 63 }
  const p = (dx: number, dz: number, height = .018): Vec3 => [cx + dx, height, cz - sign * dz]
  const fields: FieldVisual[] = [
    { kind: 'veil', color: mint, position: p(.65, -1.8, 1.25), radius: 2.6, progress: .18 + t * .64 },
    { kind: 'scan', color: mint, position: p(-.55, 2.3), radius: 5.4, progress: phase(14, 52) },
    { kind: 'anchor', color: coral, position: p(.9, 3.3), radius: 3.1, progress: phase(0, 85) },
    { kind: 'charge', color: '#ffad38', position: p(-.58, 3.9), radius: .76, progress: t },
  ]
  for (let i = 0; i < 6; i++) fields.push({ kind: 'echo', radius: 1.2, color: i < 3 ? mint : coral,
    position: p((i % 2 ? 1 : -1) * (i % 3) * .58, 1.05 * i + .6), progress: phase(i * 7, 38) })
  return { camera, fields, place: route[cut] }
}

export interface RenderProgress {
  pass: number
  total: number
  method: Method
  place: string
  fraction: number
  frame: number
  recent: number[]
}

const summarize = (data: number[]) => {
  const { count, mean, p50, p95, p99, worst } = distribution(data)
  return { count, mean, p50, p95, p99, worst }
}

export interface RenderPass {
  method: Method
  contentHash: string
  finalHash: string
  checkpointDigest: string
  skyWaitFrames: number
  delivery: ReturnType<typeof distribution>
  submit: ReturnType<typeof summarize>
  gpu?: ReturnType<typeof summarize>
  averageDrawCalls: number
  averageTriangles: number
  peakEffects: number
  framesMs: number[]
  submitMs: number[]
  gpuSamples: { frame: number; ms: number }[]
}

export interface GraphicsReport {
  seed: number
  preRoll: number
  stepsPerFrame: number
  warmupFrames: number
  measuredFrames: number
  gpuStride: number
  viewport: Pick<GameRenderer['stats'], 'width' | 'height' | 'backend' | 'vendor' | 'clouds' | 'reduced'>
  methodology: string
  passes: RenderPass[]
  sameSimulation?: boolean
}

async function runPass(graphics: GameRenderer, method: Method, pass: number, total: number, signal: AbortSignal,
    update: (p: RenderProgress) => void): Promise<RenderPass> {
  const sim = await botMatch(benchSeed)
  try {
    signal.throwIfAborted()
    const { game } = sim
    advance(sim, preRoll)
    graphics.resetScene()
    const los = (a: Vec3, b: Vec3) => game.los(...a, ...b)
    const framesMs: number[] = [], submitMs: number[] = []
    const gpuSamples: RenderPass['gpuSamples'] = []
    const { reduced, timestamps } = graphics.stats
    const usingSdf = method === 'sdf'
    let draws = 0, triangles = 0, peakEffects = 0, skyWaitFrames = 0
    let digest = 0x811c9dc5
    let pending: Promise<void> | undefined
    await new Promise<void>((resolve, reject) => {
      let index = -warmupFrames
      let last = -1, lastProgress = -Infinity, id = 0
      const begin = performance.now()
      const cleanup = () => {
        cancelAnimationFrame(id)
        signal.removeEventListener('abort', abort)
      }
      const abort = () => { cleanup(); reject(signal.reason) }
      const frame = (now: number) => {
        try {
          if (last >= 0) framesMs.push(now - last)
          if (index === measuredFrames) { cleanup(); resolve(); return }
          const warm = index < 0
          const sample = warm ? ((index + warmupFrames) * 11) % measuredFrames : index
          const { camera, fields, place } = flight(sample, reduced)
          const events: GameEvent[] = []
          if (!warm) {
            if (index === 0) graphics.resetScene()
            advance(sim, stepsPerFrame, events)
            if ((index + 1) % framesPerCut === 0) digest = mixStateHash(digest, game.state_hash())
          }
          const view = sim.readView(0, 1)
          const ms = (preRoll + sample * stepsPerFrame) * tickMs
          const draw = () => graphics.draw(view, actorAim(view), events, [], ms, los, emptyShots,
            { camera, broadcast: true, volumetric: usingSdf, extraFields: fields })
          const started = performance.now()
          if (timestamps && !warm && sample % gpuStride === 0 && !pending) {
            pending = graphics.timeGpu(draw).then(ms => {
              if (ms !== undefined && Number.isFinite(ms) && ms >= 0) gpuSamples.push({ frame: sample, ms })
            }).catch(() => { /* Optional GPU timing is unavailable on this device. */ }).finally(() => { pending = undefined })
          } else draw()
          const elapsed = performance.now() - started
          const stats = graphics.stats
          if (!warm) {
            last = now
            submitMs.push(elapsed)
            draws += stats.drawCalls
            triangles += stats.triangles
            peakEffects = Math.max(peakEffects, stats.effects)
          }
          if (now - lastProgress >= 135 || index === 0) {
            update({ pass, total, method, place: warm ? 'Warming up' : place, frame: Math.max(0, index),
              fraction: (pass - 1 + Math.max(index, 0) / measuredFrames) / total, recent: framesMs.slice(-110) })
            lastProgress = now
          }
          // Keep both passes on one sky variant. Never charge asynchronous baking to only the first pass.
          if (index === -12 && stats.baking) {
            skyWaitFrames++
            if (now - begin > 20000) throw new Error('Sky preparation took too long. Disable clouds in Settings and retry.')
          } else index++
          id = requestAnimationFrame(frame)
        } catch (error) { cleanup(); reject(error) }
      }
      signal.addEventListener('abort', abort, { once: true })
      id = requestAnimationFrame(frame)
    })
    if (pending) await pending
    signal.throwIfAborted()
    return {
      method, contentHash: formatStateHash(game.content_hash()), finalHash: formatStateHash(game.state_hash()),
      checkpointDigest: formatStateHash(digest), delivery: distribution(framesMs), submit: summarize(submitMs),
      gpu: gpuSamples.some(s => s.ms > 0) ? summarize(gpuSamples.map(s => s.ms)) : undefined,
      averageDrawCalls: draws / measuredFrames, averageTriangles: triangles / measuredFrames,
      peakEffects, skyWaitFrames, framesMs, submitMs, gpuSamples,
    }
  } finally {
    sim.game.free()
  }
}

export async function renderBenchmark(graphics: GameRenderer, first: Method, signal: AbortSignal,
  update: (p: RenderProgress) => void): Promise<GraphicsReport> {
  const methods: Method[] = graphics.stats.reduced ? ['mesh'] : first === 'sdf' ? ['sdf', 'mesh'] : ['mesh', 'sdf']
  const passes: RenderPass[] = []
  for (const method of methods) {
    signal.throwIfAborted()
    passes.push(await runPass(graphics, method, passes.length + 1, methods.length, signal, update))
  }
  const { width, height, backend, vendor, clouds, reduced } = graphics.stats
  const sameSimulation = passes.length > 1 ? passes.every(p => p.contentHash === passes[0].contentHash &&
    p.finalHash === passes[0].finalHash && p.checkpointDigest === passes[0].checkpointDigest) : undefined
  return { seed: benchSeed, preRoll, stepsPerFrame, warmupFrames, measuredFrames, gpuStride, sameSimulation,
    viewport: { width, height, backend, vendor, clouds, reduced }, passes,
    methodology: 'Four scripted cameras, staged fields and a six-bot match. Delivery uses consecutive requestAnimationFrame timestamps, including refresh limits. Submit measures host draw time. Optional WebGPU timestamps cover sampled render passes only. Warm-up and additional skyWaitFrames excluded.' }
}
