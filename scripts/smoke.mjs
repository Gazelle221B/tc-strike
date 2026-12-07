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
const captureBuild = resolve(project, 'test-results', 'capture-dist')
const shotDirectory = resolve(project, 'shots')
const errors = []
const formats = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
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
  if (measureAudio) await page.addInitScript(() => {
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(...args) {
        super(...args)
        window.smokeAudio = { context: this, oscillators: 0 }
      }
      createOscillator() {
        window.smokeAudio.oscillators++
        return super.createOscillator()
      }
    }
  })
  page.on('pageerror', (error) => errors.push(error.stack ?? String(error)))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto(url, { waitUntil: 'networkidle' })
  const start = page.getByRole('button', { name: 'クリックで開始' })
  await page.waitForFunction(() => window.__tcStrike, undefined, { timeout: 15000 })
  const state = await page.evaluate(() => window.__tcStrike)
  assert.equal(state.backend, 'webgpu')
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
    await unlocked.getByRole('button', { name: '購入メニュー' }).click()
    const buy = unlocked.getByRole('dialog', { name: '購入メニュー' })
    await buy.getByRole('button', { name: /アーマー/ }).click()
    await buy.getByRole('status').getByText('アーマー を購入しました').waitFor()
    assert.equal(await buy.locator('.money').innerText(), '$150')
    assert.deepEqual(await unlocked.evaluate(() => [document.pointerLockElement, window.__tcStrike.tick]), [null, 0])
  } finally {
    await unlocked.close()
  }

  const { page, start } = await open(browser, url, true)
  try {
    const adapter = await page.evaluate(async () => {
      const gpu = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
      return { vendor: gpu?.info.vendor, fallback: gpu?.info.isFallbackAdapter }
    })
    assert.notEqual(adapter.fallback, true, 'Edge selected a software adapter')
    await startRound(page, start)
    await page.keyboard.down('Tab')
    const board = page.getByRole('region', { name: 'スコアボード' })
    await board.waitFor()
    assert.equal(await board.locator('tbody tr').count(), 6)
    await page.keyboard.up('Tab')
    await board.waitFor({ state: 'hidden' })
    await page.keyboard.press('b')
    const buy = page.getByRole('dialog', { name: '購入メニュー' })
    await buy.waitFor()
    assert.equal(await page.evaluate(() => document.pointerLockElement?.tagName), 'CANVAS')
    await page.keyboard.press('f')
    await buy.getByRole('status').getByText('アーマー を購入しました').waitFor()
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
    assert.equal(await page.getByRole('dialog', { name: '設定' }).count(), 0)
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
    const sounds = await page.evaluate(() => ({ state: window.smokeAudio?.context.state, count: window.smokeAudio?.oscillators }))
    assert.equal(sounds.state, 'running')
    assert.ok(sounds.count >= 5, 'procedural sound sources did not start')
    await page.keyboard.press('Escape')
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.waitFor()
    await settings.getByLabel('敵の色').selectOption('yellow')
    assert.equal(await page.locator('.hud').getAttribute('data-enemy-color'), 'yellow')
    await settings.getByRole('button', { name: '前進 のキー' }).click()
    await page.keyboard.press('ArrowUp')
    await settings.getByRole('status').filter({ hasText: '前進 を ArrowUp に設定しました' }).waitFor({ timeout: 5000 })
    await settings.getByRole('button', { name: 'プレイに戻る' }).click()
    await page.waitForFunction(() => document.pointerLockElement?.tagName === 'CANVAS')
    const final = await page.evaluate(() => window.__tcStrike)
    assert.ok(final.tick >= tick + 300)
    assert.deepEqual(errors, [])
    console.log('Edge ' + browser.version() + ' WebGPU (' + (adapter.vendor || 'hardware') + ') | 3v3 | armor $800 → $150 | pistol ' +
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
          await page.getByRole('dialog', { name: '購入メニュー' }).waitFor()
          assert.equal(await page.evaluate(() => document.pointerLockElement?.tagName), 'CANVAS')
        } else {
          await page.getByLabel('プレイ情報').waitFor()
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
    assert.equal(hashes.size, views.length, 'all six views must be distinct')
  } finally {
    server.close()
  }
}

const { server, url } = await serve(resolve(project, 'dist'))
let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: false })
  await smoke(browser, url)
  if (capture) await takeShots(browser)
  assert.deepEqual(errors, [])
  console.log('Console errors: 0 | page errors: 0')
} catch (error) {
  console.error(error)
  if (errors.length) console.error(errors.join('\n'))
  process.exitCode = 1
} finally {
  await browser?.close()
  server.close()
}
