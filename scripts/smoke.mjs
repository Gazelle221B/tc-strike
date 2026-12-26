import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const project = fileURLToPath(new URL('../', import.meta.url))
const capture = process.argv.includes('--shots')
const option = name => {
  const i = process.argv.indexOf(name)
  if (i < 0) return undefined
  assert.ok(process.argv[i + 1] && !process.argv[i + 1].startsWith('--'), 'Expected a value for ' + name)
  return process.argv[i + 1]
}
const channel = option('--channel') ?? 'msedge'
const gl = process.argv.includes('--webgl')
const published = option('--url')
const backend = gl ? 'webgl2' : 'webgpu'
const captureBuild = resolve(project, 'test-results', 'capture-dist')
const shotDirectory = resolve(project, 'shots')
const errors = []
const formats = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon' }

async function serve(root) {
  await stat(resolve(root, 'index.html'))
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
      if (pathname === '/favicon.ico') return response.writeHead(204).end()
      const filename = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
      if (!filename.startsWith(root + sep) || !(await stat(filename)).isFile()) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'Content-Type': formats[extname(filename)] ?? 'application/octet-stream' })
      const stream = createReadStream(filename)
      stream.on('error', () => response.destroy())
      stream.pipe(response)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', done)
  })
  return { server, url: 'http://127.0.0.1:' + server.address().port + '/' }
}

async function open(browser, url, measureAudio = false) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
  page.setDefaultTimeout(12000)
  const target = new URL(url)
  target.searchParams.set('seed', '1296651092')
  if (gl) target.searchParams.set('renderer', 'webgl2')
  await page.route('**/*', route => {
    const req = new URL(route.request().url())
    if (!req.protocol.startsWith('http') || req.origin === target.origin) return route.continue()
    errors.push('Unexpected network origin ' + req.origin)
    return route.abort()
  })
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()) })
  if (measureAudio) await page.addInitScript(() => {
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(...args) {
        super(...args)
        window.smokeAudio ??= { contexts: [], oscillators: 0 }
        window.smokeAudio.contexts.push(this)
      }
      createOscillator() {
        window.smokeAudio.oscillators++
        return super.createOscillator()
      }
    }
  })
  page.on('pageerror', (error) => errors.push(error.stack ?? String(error)))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto(target.href, { waitUntil: 'networkidle' })
  const start = page.getByRole('button', { name: 'Play solo' })
  await page.waitForFunction(() => window.__tcStrike, undefined, { timeout: 15000 })
  const state = await page.evaluate(() => window.__tcStrike)
  assert.equal(state.backend, backend)
  assert.equal(state.tick, 0)
  return { page, start }
}

async function startRound(page, start) {
  await start.click()
  await page.waitForFunction(() => document.pointerLockElement?.tagName === 'CANVAS')
  await page.waitForFunction(() => window.__tcStrike.tick > 0)
}

async function smoke(browser, url) {
  const { page: unlocked } = await open(browser, url)
  try {
    await unlocked.getByRole('button', { name: 'Buy menu' }).click()
    const buy = unlocked.getByRole('dialog', { name: 'Buy menu' })
    await buy.getByRole('button', { name: /^Armor/ }).click()
    await buy.getByRole('status').filter({ hasText: 'Armor purchased' }).waitFor()
    assert.equal(await buy.locator('.money').innerText(), '$150')
    assert.deepEqual(await unlocked.evaluate(() => [document.pointerLockElement, window.__tcStrike.tick]), [null, 0])
  } finally {
    await unlocked.close()
  }

  // Losing the pointer while shopping must leave a keyboard-accessible path back.
  const { page: lost, start: enter } = await open(browser, url)
  try {
    await startRound(lost, enter)
    await lost.keyboard.press('b')
    const buy = lost.getByRole('dialog', { name: 'Buy menu' })
    await buy.waitFor()
    await lost.evaluate(() => document.exitPointerLock())
    await lost.waitForFunction(() => !document.pointerLockElement)
    await lost.keyboard.press('Escape')
    const paused = lost.getByRole('dialog', { name: 'Settings' })
    await paused.waitFor()
    await paused.getByRole('button', { name: 'Resume' }).click()
    await lost.waitForFunction(() => document.pointerLockElement?.tagName === 'CANVAS')
  } finally {
    await lost.close()
  }

  const { page, start } = await open(browser, url, true)
  try {
    const adapter = gl ? { vendor: 'compatibility path', fallback: false } : await page.evaluate(async () => {
      const gpu = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
      return { vendor: gpu?.info.vendor, fallback: gpu?.info.isFallbackAdapter }
    })
    assert.notEqual(adapter.fallback, true, 'Browser selected a software adapter')
    await startRound(page, start)
    await page.keyboard.down('Tab')
    const board = page.getByRole('region', { name: 'Scoreboard' })
    await board.waitFor()
    assert.equal(await board.locator('tbody tr').count(), 6)
    await page.keyboard.up('Tab')
    await board.waitFor({ state: 'hidden' })
    await page.keyboard.press('b')
    const buy = page.getByRole('dialog', { name: 'Buy menu' })
    await buy.waitFor()
    assert.equal(await page.evaluate(() => document.pointerLockElement?.tagName), 'CANVAS')
    await page.keyboard.press('f')
    await buy.getByRole('status').filter({ hasText: 'Armor purchased' }).waitFor()
    assert.equal(await buy.locator('.money').innerText(), '$150')
    await page.keyboard.press('b')
    await buy.waitFor({ state: 'hidden' })
    await page.keyboard.press('b')
    await buy.waitFor()
    const arrow = page.locator('.radar-player')
    const origin = await arrow.getAttribute('transform')
    const startPosition = origin?.match(/translate\(([^ ]+) ([^)]+)\)/)?.slice(1).map(Number)
    assert.ok(startPosition, 'radar carries the actual player position')
    await page.keyboard.down('w')
    await page.waitForFunction(() => window.__tcStrike.phase === 'live')
    await buy.waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('dialog', { name: 'Settings' }).count(), 0)
    assert.equal(await page.evaluate(() => document.pointerLockElement?.tagName), 'CANVAS')
    const tick = await page.evaluate(() => window.__tcStrike.tick)
    const ammo = page.locator('[data-ammo]')
    const before = Number(await ammo.innerText())
    for (let i = 0; i < 5; i++) {
      await page.mouse.down()
      await page.waitForTimeout(100)
      await page.mouse.up()
      await page.waitForTimeout(190)
    }
    await page.waitForFunction((initial) => window.__tcStrike.tick >= initial + 300, tick)
    await page.keyboard.up('w')
    const moved = (await arrow.getAttribute('transform'))?.match(/translate\(([^ ]+) ([^)]+)\)/)?.slice(1).map(Number)
    assert.ok(moved && Math.hypot(moved[0] - startPosition[0], moved[1] - startPosition[1]) > 2, 'movement did not reach the HUD')
    const after = Number(await ammo.innerText())
    assert.ok(after < before, 'ammo did not decrease after firing')
    const sounds = await page.evaluate(() => ({ state: window.smokeAudio?.contexts.find(c => c.state === 'running')?.state, count: window.smokeAudio?.oscillators }))
    assert.equal(sounds.state, 'running')
    assert.ok(sounds.count >= 5, 'procedural sound sources did not start')
    await page.keyboard.press('Escape')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.waitFor()
    await settings.getByLabel('Enemy color').selectOption('yellow')
    assert.equal(await page.locator('.hud').getAttribute('data-enemy-color'), 'yellow')
    const fire = settings.getByRole('button', { name: 'Fire key' })
    await fire.click()
    assert.equal(await fire.getAttribute('aria-pressed'), 'true')
    await fire.click()
    assert.equal(await fire.getAttribute('aria-pressed'), 'false', 'a primary click must finish the binding')
    assert.equal(await fire.textContent(), 'LMB')
    await settings.getByRole('button', { name: 'Forward key' }).click()
    await page.keyboard.press('ArrowUp')
    await settings.getByRole('status').filter({ hasText: 'Forward bound to ArrowUp' }).waitFor({ timeout: 5000 })
    await settings.getByRole('button', { name: 'Resume' }).click()
    await page.waitForFunction(() => document.pointerLockElement?.tagName === 'CANVAS')
    await settings.waitFor({ state: 'hidden' })
    await page.waitForFunction(previous => window.__tcStrike.tick > previous, await page.evaluate(() => window.__tcStrike.tick))
    const final = await page.evaluate(() => window.__tcStrike)
    assert.ok(final.tick >= tick + 300)
    assert.deepEqual(errors, [])
    await page.keyboard.press('Escape')
    await settings.waitFor()
    await settings.getByRole('button', { name: 'Leave to lobby' }).click()
    await start.waitFor()
    console.log(channel + ' ' + browser.version() + ' ' + backend + ' (' + (adapter.vendor || 'hardware') + ') | 3v3 | armor $800 → $150 | pistol ' +
      before + ' → ' + after + ' | tick ' + tick + ' → ' + final.tick + ' | AudioContext running, ' + sounds.count +
      ' oscillators | settings and binding applied')
  } catch (error) {
    await mkdir(resolve(project, 'test-results'), { recursive: true })
    await page.screenshot({ path: resolve(project, 'test-results', 'smoke-failure.png'), timeout: 3000 }).catch(() => {})
    throw error
  } finally {
    await page.close()
  }
}

/** A real route to the gate. No debug commands set positions, hits, fields or ammunition. */
async function gate(browser, url) {
  const { page, start } = await open(browser, url)
  try {
    // This route uses only WASD, inspection and the trigger. On Windows a locked
    // headless window can still receive desktop mouse deltas and veer into a crate.
    await page.evaluate(() => window.addEventListener('mousemove', e => {
      if (document.pointerLockElement) e.stopImmediatePropagation()
    }, { capture: true }))
    await startRound(page, start)
    await page.keyboard.press('Space')
    await page.waitForFunction(() => window.__tcStrike.phase === 'live')
    await page.keyboard.down('d')
    await page.waitForFunction(() => document.querySelector('.radar-player')?.transform.baseVal.getItem(0).matrix.e >= 19.7)
    await page.keyboard.up('d')
    await page.keyboard.down('w')
    await page.waitForFunction(() => document.querySelector('.radar-player')?.transform.baseVal.getItem(0).matrix.f <= 10.7)
    await page.keyboard.up('w')
    const advance = async ticks => page.waitForFunction(t => window.__tcStrike.tick >= t,
      await page.evaluate(() => window.__tcStrike.tick) + ticks)
    await advance(25)
    const reticle = page.locator('.ep-breach')
    const ammo = page.locator('[data-ammo]')
    await reticle.filter({ hasText: '2 HITS' }).waitFor()
    // The local inspection pose must not consume ammunition or block the first shot.
    await page.keyboard.down('i')
    await advance(27)
    assert.equal(await ammo.innerText(), '12')
    // A coordinate click in pointer lock would also turn the player.
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.up('i')
    await reticle.filter({ hasText: '1 HIT' }).waitFor()
    assert.equal(await ammo.innerText(), '11')
    await advance(24)
    await page.mouse.down()
    await page.mouse.up()
    await advance(24)
    await reticle.waitFor({ state: 'hidden' })
    assert.equal(await ammo.innerText(), '10')
    for (const key of ['c', 'x', 'v']) await page.keyboard.press(key)
    await page.waitForFunction(() => document.querySelectorAll('.ep-kit [data-spent="true"]').length === 3)
    await page.evaluate(() => document.exitPointerLock())
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.waitFor()
    const at = await page.evaluate(() => window.__tcStrike.tick)
    await page.setViewportSize({ width: 900, height: 900 })
    await page.waitForFunction(() => document.querySelector('canvas').width === 900)
    assert.equal(await page.evaluate(() => window.__tcStrike.tick), at, 'solo clock advanced while paused')
    console.log('A Gate opened in two shots, all three tools deployed, paused resize and clock OK')
  } finally { await page.close() }
}

async function range(browser, url) {
  const { page } = await open(browser, url)
  const mode = name => page.locator('.rg[data-mode="' + name + '"]').waitFor({ timeout: name === 'results' ? 50000 : 12000 })
  try {
    await page.getByRole('button', { name: 'Aim range' }).click()
    await mode('ready')
    assert.equal(await page.locator('.rg-weapons input').count(), 4)
    await page.getByRole('button', { name: /Click to start/ }).click()
    await mode('live')
    const before = await page.locator('.rg-ammo strong').innerText()
    await page.mouse.down()
    await page.waitForFunction(value => document.querySelector('.rg-ammo strong').innerText !== value, before)
    await page.mouse.up()
    await page.evaluate(() => document.exitPointerLock())
    await mode('paused')
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await mode('live')
    await mode('results')
    await page.getByRole('region', { name: 'Run results' }).waitFor()
    await page.getByRole('button', { name: 'Exit range' }).click()
    await page.getByRole('button', { name: 'Play solo' }).waitFor()
    console.log('Range: 4 loadouts, shot, pause, resume, full 30-second run and results')
  } finally { await page.close() }
}

async function network(browser, url) {
  const { page } = await open(browser, url)
  const click = name => page.getByRole('button', { name, exact: true }).click({ timeout: 35000 })
  try {
    await click('Proving ground')
    await page.getByRole('button', { name: /Mist network/ }).click()
    await click('Start test')
    await click('Drop host')
    const taken = page.getByText(/took over\. Room synced in/)
    await taken.waitFor({ timeout: 35000 })
    console.log('Mist lab', await taken.innerText())
    await click('Rejoin peer')
    const rejoin = page.getByText(/rejoined as a client\. Room synced in/)
    await rejoin.waitFor({ timeout: 35000 })
    console.log('Mist lab', await rejoin.innerText())
    await click('Stop')
    await click('Back')
    await page.waitForFunction(() => !document.querySelector('iframe'))
    assert.equal(await page.locator('.nl-state').count(), 0)
  } finally { await page.close() }
}

async function takeShots(browser) {
  const build = spawnSync(process.execPath, [
    resolve(project, 'node_modules/vite/bin/vite.js'), 'build', '--mode', 'shots', '--outDir', captureBuild,
  ], { cwd: project, stdio: 'inherit' })
  assert.equal(build.status, 0, 'readability build failed')
  const { server, url } = await serve(captureBuild)
  await mkdir(shotDirectory, { recursive: true })
  const views = [
    ['a-long', '01-a-long.png'], ['b-tunnel', '02-b-tunnel.png'], ['mid', '03-mid.png'],
    ['cover', '04-cover.png'], ['buy', '05-buy.png'], ['echo', '06-mist-echo.png'],
    ['shutter-closed', '07-sealed.png'], ['shutter-cracked', '08-hit.png'], ['shutter-open', '09-breached.png'],
  ]
  const hashes = new Set()
  try {
    for (const [id, filename] of views) {
      const { page, start } = await open(browser, url + '?shot=' + id)
      try {
        await page.locator('canvas[data-shot="' + id + '"]').waitFor()
        if (id === 'buy') {
          await startRound(page, start)
          await page.keyboard.press('b')
          await page.getByRole('dialog', { name: 'Buy menu' }).waitFor()
          assert.equal(await page.evaluate(() => document.pointerLockElement?.tagName), 'CANVAS')
        } else {
          await page.getByLabel('Match HUD').waitFor()
          if (id === 'shutter-closed') await page.getByText('BREACH · 2 HITS').waitFor()
          if (id === 'shutter-cracked') await page.getByText('BREACH · 1 HIT', { exact: true }).waitFor()
          if (id === 'shutter-open') assert.equal(await page.locator('.ep-breach').count(), 0)
        }
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
        const saved = resolve(shotDirectory, filename)
        await page.screenshot({ path: saved })
        const png = await readFile(saved)
        assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
        assert.equal(png.readUInt32BE(16), 1280)
        assert.equal(png.readUInt32BE(20), 720)
        hashes.add(createHash('sha256').update(png).digest('hex'))
        console.log('shots/' + filename)
      } finally {
        await page.close()
      }
    }
    assert.equal(hashes.size, views.length, 'all captured views must be distinct')
  } finally {
    server.close()
  }
}

const { server, url } = published ? { url: published } : await serve(resolve(project, option('--dist') ?? 'dist'))
let browser
try {
  browser = await chromium.launch({ channel, headless: !process.argv.includes('--headed'), args: ['--enable-gpu'] })
  await smoke(browser, url)
  if (process.argv.includes('--extended')) {
    await gate(browser, url)
    await network(browser, url)
    await range(browser, url)
  }
  if (capture) await takeShots(browser)
  assert.deepEqual(errors, [])
  console.log('Console errors: 0 | page errors: 0')
} catch (error) {
  console.error(error)
  if (errors.length) console.error(errors.join('\n'))
  process.exitCode = 1
} finally {
  await browser?.close()
  server?.close()
}
