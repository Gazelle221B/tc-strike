/** Frame delivery time (rAF), not GPU execution time. Ignore the first frame of each window. */
export function distribution(values: readonly number[]) {
  if (values.length === 0) return { count: 0, fps: 0, mean: 0, p50: 0, p95: 0, p99: 0, worst: 0, overBudget: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const q = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
  const mean = sorted.reduce((sum, n) => sum + n, 0) / sorted.length
  return { count: sorted.length, fps: mean > 0 ? 1000 / mean : 0, mean, p50: q(.50), p95: q(.95),
    p99: q(.99), worst: q(1), overBudget: sorted.filter(ms => ms > 1000 / 30).length }
}

export class FrameMeter {
  private last = -1
  private updated = -1
  readonly samples: number[] = []
  fps = 0
  p95 = 0
  frame(now: number) {
    if (this.last >= 0 && now > this.last) {
      this.samples.push(now - this.last)
      if (this.samples.length > 120) this.samples.shift()
      if (now - this.updated > 250) {
        const stats = distribution(this.samples)
        this.fps = stats.fps
        this.p95 = stats.p95
        this.updated = now
      }
    }
    this.last = now
  }
  reset() {
    this.samples.length = 0
    this.last = this.updated = -1
    this.fps = this.p95 = 0
  }
}

export function downloadReport(prefix: string, report: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'echo-pier-' + prefix + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
