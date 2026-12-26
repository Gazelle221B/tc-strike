// node scripts/showcase.mjs [--dist dist | --url https://host/game/] [--channel msedge|chrome] [--bench] [--cast]
// Run from the repository root. --bench includes both full benchmark runs and exports.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { preview } from 'vite'

const { values: { dist, url, channel, bench, cast } } = parseArgs({ options: {
  dist: { type: 'string' }, url: { type: 'string' },
  channel: { type: 'string', default: 'msedge' }, bench: { type: 'boolean' }, cast: { type: 'boolean' },
} })
assert.ok(!url || !dist, 'Choose --url or --dist')
assert.ok(['chrome', 'msedge'].includes(channel), 'Use --channel chrome or msedge')
const out = resolve('test-results/showcase')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const home = page => button(page, 'Play solo').waitFor()
const lab = page => page.getByRole('heading', { name: 'Proving ground' }).waitFor()

async function download(page, name, file) {
  const [item] = await Promise.all([page.waitForEvent('download'), click(page, name)])
  assert.match(item.suggestedFilename(), /\.json$/i)
  await item.saveAs(file)
  return JSON.parse(await readFile(file, 'utf8'))
}

async function openFile(page, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Open match file')])
  await chooser.setFiles(file)
}

async function armory(page) {
  await click(page, 'Armory')
  const panel = page.getByRole('region', { name: 'Armory' })
  await panel.waitFor()
  const stage = panel.getByRole('group', { name: 'Model inspection' })
  const selected = async name => assert.equal(await button(page, name).getAttribute('aria-pressed'), 'true')
  const change = async name => { await click(page, name); await selected(name) }
  await selected('Rook')
  for (const name of ['Nori', 'Keel', 'Volt', 'Kite', 'Delta']) await change(name)
  await panel.getByRole('combobox', { name: 'Held weapon' }).selectOption('4')
  const motion = panel.getByRole('combobox', { name: 'Motion' })
  for (const pose of ['walk', 'run', 'strafe', 'crouch', 'fire', 'reload']) {
    await motion.selectOption(pose)
    await button(page, 'Pause motion').waitFor()
    await page.waitForTimeout(pose === 'reload' ? 1500 : pose === 'fire' ? 850 : 220)
  }
  await click(page, 'Pause motion')
  await click(page, 'Play motion')
  await click(page, 'Zoom in')
  assert.equal(await panel.locator('output').innerText(), '120%')
  const box = await stage.boundingBox()
  assert.ok(box && box.width > 300 && box.height > 100)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.45, { steps: 10 })
  await page.mouse.up()
  await stage.press('ArrowRight')
  await change('Weapons')
  assert.equal(await panel.locator('output').innerText(), '100%')
  await selected('Longbow')
  await change('Action view')
  for (const name of ['Halcyon', 'Vesper', 'P-9']) {
    await change(name)
    await selected('Action view')
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  await click(page, 'Reset view')
  assert.equal(await button(page, 'Action view').getAttribute('aria-pressed'), 'false')
  await change('Blade')
  assert.equal(await button(page, 'Action view').count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await change('Operators')
  await change('Rook')
  assert.equal(await motion.inputValue(), 'idle')
  assert.equal(await motion.locator('option[value="reload"]').count(), 0)
  await motion.selectOption('run')
  await click(page, 'Pause motion')
  assert.ok(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1))
  await click(page, 'Lobby')
  await home(page)
  console.log('Armory: 6 operators, 5 weapons, 6 motions, pause/resume, action view, zoom, orbit and compact layout')
}

/** Measure actual scheduled clips, including the two taps into the same-tab spectator links. */
async function broadcast(page) {
  await page.goto(new URL('#decider', page.url()).href)
  await button(page, 'Watch decider').waitFor()
  const score = page.locator('.ep-cast-score')
  assert.deepEqual(await score.locator('strong').allTextContents(), ['6', '6'])
  await click(page, 'Exit showmatch')
  await page.goto(new URL('#showmatch', page.url()).href)
  await button(page, 'Watch showmatch').waitFor()
  assert.deepEqual(await score.locator('strong').allTextContents(), ['0', '0'])
  await click(page, 'Exit showmatch')

  // A cold deep link must stop at 6–6 and stay silent until a user gesture.
  await page.addInitScript(() => {
    window.calls = []
    const proto = AudioBufferSourceNode.prototype
    const start = proto.start
    proto.start = function (...args) {
      if (Math.abs(this.buffer?.duration - 21.805) < .1) window.calls.push(args[1])
      return start.apply(this, args)
    }
  })
  const target = new URL('#decider', page.url()).href
  await page.goto('about:blank')
  await page.goto(target)
  await button(page, 'Watch decider').waitFor()
  await click(page, 'Frame metrics')
  await page.getByText(/23,810 ticks/).waitFor()
  assert.deepEqual(await page.evaluate(() => window.calls), [])
  await click(page, 'Frame metrics')
  await click(page, 'Watch decider')
  await page.locator('.ep-alive.clutch').filter({ hasText: 'Rook' }).waitFor()
  await page.getByRole('progressbar', { name: /Planting/ }).waitFor()
  await page.locator('.ep-medal[data-rank="3"]').waitFor({ timeout: 45000 })
  await page.getByRole('progressbar', { name: /Defusing/ }).waitFor()
  await button(page, 'Match report').waitFor()
  await score.getByText(/FINAL/).waitFor()
  assert.deepEqual(await score.locator('strong').allTextContents(), ['6', '7'])
  assert.deepEqual(await page.evaluate(() => window.calls), [2.1, 9.345, 7.19, 11.085, 12.97, 18.46, 19.86])
  console.log('Decider at 1x: 7 English calls, 1v3, plant, ace, defuse, 6–7 final')
}

async function replay(page) {
  await click(page, 'Watch replay')
  await click(page, 'Pause')
  const timeline = page.getByRole('slider', { name: 'Timeline' })
  await timeline.press('Home')
  await click(page, 'Forward 1s')
  assert.equal(Number(await timeline.inputValue()), 1000)
  await page.getByRole('combobox', { name: 'Camera' }).selectOption({ label: 'ATK · Delta' })
  await page.locator('.rs-watch').getByText('Delta', { exact: true }).waitFor()
  const speed = page.getByRole('combobox', { name: 'Playback speed' })
  await speed.selectOption('2')
  assert.equal(await speed.inputValue(), '2')
  await click(page, 'Play')
  await page.waitForFunction(() => document.querySelector('[aria-label="Timeline"]')?.valueAsNumber > 1000)
  const plays = page.getByRole('navigation', { name: 'Key plays' })
  const headshot = plays.getByRole('button', { name: /Rook · Headshot on Volt/ })
  await headshot.click()
  await page.locator('.rs-watch').getByText('Rook', { exact: true }).waitFor()
  await page.locator('.ep-medal[data-head="true"]').waitFor()
  await plays.getByRole('button', { name: /Rook · Defuse/ }).click()
  await page.waitForFunction(() => document.querySelector('[aria-label="Timeline"]').valueAsNumber >= 15000)
  await click(page, 'Results')
}

async function showmatch(page) {
  await click(page, 'Showmatch')
  const score = page.locator('.ep-cast-score')
  await score.getByText(/R01 · Live/).waitFor()
  await click(page, 'Pause')
  await click(page, 'Frame metrics')
  await page.getByText(/LOCAL BOTS · SEED 2155/).waitFor()
  const ticks = async () => Number((await page.getByText(/ticks · 64 Hz/).textContent()).split(' ')[0].replaceAll(',', ''))
  const start = await ticks()
  await click(page, 'Next play')
  await button(page, 'Pause').waitFor()
  await click(page, 'Sky cam')
  await page.locator('.ep-focus').filter({ hasText: /Sky cam\s*TRACK/ }).waitFor()
  assert.ok(await ticks() > start + 40, 'Next play should skip ahead at least 0.65 s at 64 Hz')
  await click(page, 'Auto director')
  await page.locator('.ep-focus').getByText('AUTO').waitFor()
  await click(page, 'Deciding round')
  await score.getByText(/R13 · Live/).waitFor()
  assert.deepEqual(await score.locator('strong').allTextContents(), ['6', '6'])
  for (const speed of ['2×', '4×', '8×']) {
    await click(page, 'Playback speed')
    await button(page, 'Playback speed').filter({ hasText: speed }).waitFor()
  }
  await button(page, 'Match report').waitFor({ timeout: 90_000 })
  assert.deepEqual(await score.locator('strong').allTextContents(), ['6', '7'])
  await click(page, 'Match report')
  await page.getByRole('heading', { name: 'DEF WIN' }).waitFor()
  assert.equal(await page.getByRole('rowheader').count(), 6)
  await replay(page)
  const file = resolve(out, 'match.json')
  const data = await download(page, 'Save JSON', file)
  const { seed, result, reelSha256 } = data.receipt
  assert.deepEqual([seed, result.rounds, result.scoreAtk, result.scoreDef], [2155, 13, 6, 7])
  assert.match(reelSha256, /^[\da-f]{64}$/)
  assert.ok(data.reel.frames.length > 1 && data.reel.frames.every(f => f.view.header.roundNo === 13))
  await click(page, 'Lobby')
  await home(page)
  console.log('Showmatch 2155: R13 6–6 → 6–7, final-round replay and signed export', data.signature.algorithm)
  return { file, data }
}

async function archive(page, { file, data }) {
  await click(page, 'Replays')
  await page.getByRole('heading', { name: 'Match archive' }).waitFor()
  await openFile(page, file)
  await page.getByText('Verified · ' + data.signature.algorithm).waitFor()
  await page.getByRole('heading', { name: 'DEF WIN' }).waitFor()
  await replay(page)
  // Change a valid field, leaving the original download intact. Exercise signature rejection, not JSON parsing.
  const corrupt = { ...data, receipt: { ...data.receipt, seed: data.receipt.seed + 1 } }
  await openFile(page, { name: 'corrupt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(corrupt)) })
  await page.getByRole('alert').filter({ hasText: 'The file does not match its signature.' }).waitFor()
  await click(page, 'Lobby')
  await home(page)
  console.log('Fresh archive: verified import, replay, tampered receipt rejected')
}

async function sound(page) {
  const files = new Set()
  const record = response => {
    const path = new URL(response.url()).pathname
    if (response.ok() && /\/media\/.*\.(mp3|wav)$/.test(path)) files.add(path.split('/').at(-1))
  }
  page.on('response', record)
  await click(page, /Sound stage/i)
  const tracks = page.getByRole('radiogroup', { name: 'Recording' }).getByRole('radio')
  await tracks.first().waitFor()
  assert.equal(await tracks.count(), 16)
  for (const track of await tracks.all()) {
    await track.click()
    const id = await track.getAttribute('data-track')
    await click(page, 'Play')
    // The shortest effects may finish before a Pause button can be observed.
    await page.locator('.ss-live b').filter({ hasText: /^[1-9]\d*%$/ }).waitFor()
    assert.ok(files.has(id + '.wav') || files.has(id + '.mp3'), 'Missing audio response for ' + id)
  }
  page.off('response', record)
  assert.equal(files.size, 16)
  const facing = page.getByRole('slider', { name: 'Direction you face' })
  await facing.press('ArrowRight')
  assert.equal(await facing.getAttribute('aria-valuenow'), '5')
  await click(page, 'Fire')
  const measurement = page.locator('output').filter({ hasText: /\d+\.\d dB measured/ })
  console.log('Sound stage: 16 live measurements, spatial shot', await measurement.textContent())
  await click(page, 'Back')
  await lab(page)
  assert.equal(await tracks.count(), 0)
}

async function benchmark(page, kind) {
  const gpu = kind === 'graphics'
  await click(page, gpu ? /Rendering/i : /Simulation/i)
  if (gpu) await click(page, 'Mesh')
  await click(page, 'Start test')
  await click(page, 'Cancel')
  await page.getByRole('status').filter({ hasText: 'Run cancelled.' }).waitFor()
  if (bench) {
    await click(page, 'Start test')
    const error = page.locator('.bm-error')
    await button(page, 'Export JSON').or(error).first().waitFor({ timeout: 240_000 })
    if (await error.isVisible()) throw new Error(await error.textContent())
    const report = await download(page, 'Export JSON', resolve(out, kind + '.json'))
    await page.getByRole('heading', { name: gpu ? 'Frame delivery' : 'Simulation throughput' }).waitFor()
    assert.equal(report.game, 'ECHO PIER')
    assert.equal(report.kind, kind)
    const r = report.result
    if (gpu) {
      assert.equal(r.sameSimulation, true)
      assert.deepEqual(r.passes.map(p => p.method), ['mesh', 'sdf'])
      assert.ok(r.measuredFrames > 0 && r.passes.every(p => p.framesMs.length === r.measuredFrames))
      assert.equal(r.passes[0].finalHash, r.passes[1].finalHash)
      console.log('Rendering: matched Mesh/SDF passes, frames per pass', r.measuredFrames)
    } else {
      assert.equal(r.deterministic, true)
      assert.equal(r.hashes.length, r.workers + 1)
      assert.equal(new Set(r.hashes).size, 1)
      assert.equal(r.ticks, r.workers * report.setup.ticksPerWorker)
      console.log('Simulation: workers and replay agree', r.hashes)
    }
  }
  await click(page, 'Back')
  await lab(page)
  assert.equal(await page.getByRole('region', { name: /benchmark/i }).count(), 0)
  assert.ok(!page.workers().some(w => w.url().includes('cpu.worker')), 'CPU worker still active after Back')
}

async function run(browser, root, scenario) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale: 'en-US',
    viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' })
  const errors = []
  try {
    await context.route('**/*', route => {
      const target = new URL(route.request().url())
      if (target.origin === root.origin) return route.continue()
      errors.push('Blocked external request: ' + target.origin)
      return route.abort()
    })
    await context.routeWebSocket(/.*/, socket => {
      errors.push('Unexpected WebSocket: ' + socket.url())
      socket.close()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(30_000)
    page.on('pageerror', error => errors.push(error.stack || error.message))
    page.on('crash', () => errors.push('Page crashed'))
    try {
      await page.goto(root.href, { waitUntil: 'domcontentloaded' })
      await home(page)
      assert.match(await page.title(), /ECHO PIER/)
      const result = await scenario(page)
      assert.deepEqual(errors, [])
      return result
    } catch (error) {
      console.error(errors, await page.locator('body').innerText({ timeout: 2000 }).catch(() => 'Page unavailable'))
      await page.screenshot({ path: resolve(out, 'failure.png'), timeout: 5000 }).catch(() => {})
      throw error
    }
  } finally { await context.close() }
}

await mkdir(out, { recursive: true })
const server = url ? undefined : await preview({ configFile: false, build: { outDir: resolve(dist ?? 'dist') },
  preview: { host: '127.0.0.1', port: 0, open: false } })
let browser
try {
  const root = new URL(url ?? server.resolvedUrls.local[0])
  if (!root.pathname.endsWith('/')) root.pathname += '/'
  console.log('Showcase', channel, root.origin + root.pathname)
  browser = await chromium.launch({ channel, headless: true, args: ['--enable-gpu'] })
  await run(browser, root, armory)
  if (cast) await run(browser, root, broadcast)
  const match = await run(browser, root, showmatch)
  await run(browser, root, async page => {
    await archive(page, match)
    await click(page, 'Proving ground')
    await sound(page)
    await benchmark(page, 'graphics')
    await benchmark(page, 'compute')
    await click(page, 'Lobby')
    await home(page)
  })
  console.log('PASS', channel, bench ? 'including benchmark exports' : 'benchmark cancellation only')
} finally {
  await browser?.close()
  await server?.close()
}
