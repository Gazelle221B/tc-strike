// node scripts/rooms-smoke.mjs  (requires the current game WASM and headless Chrome)
// Two real app tabs, one fresh origin. Only the Room network argument is injected:
// openLocalMist uses a shared BroadcastChannel for Nostr and real MistLib WebRTC for play.
// The extra metrics getter is read-only. No game, input, clock or pointer-lock mocks.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = resolve(root, 'test-results', 'rooms-smoke')
const session = randomUUID()
const problems = []
const pages = []
const localIPs = Object.values(networkInterfaces()).flat().map(n => n.address)
const rules = JSON.parse(await readFile(resolve(root, 'crates/cs-core/params/default.json'), 'utf8'))
const button = (page, name) => page.getByRole('button', { name, exact: true })
const state = page => page.evaluate(() => window.__tcStrike)

const localNetwork = {
  name: 'rooms-smoke',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/src/game/session.ts')) return
    const needle = '}, undefined, onFatal)'
    assert.equal(code.split(needle).length, 2, 'Expected exactly one Room default network argument')
    return "import { openLocalMist } from '../net/mistLocal'\n" + code.replace(needle,
      `}, openLocalMist({ session: '${session}' }).network, onFatal)
       window.roomMetrics = () => this.metrics`)
  },
}

async function isolate(context, origin) {
  // Only Vite may use the loopback origin. Mist signaling runs entirely in the tabs.
  await context.route('**/*', route => {
    const url = route.request().url()
    if (new URL(url).origin === origin) return route.continue()
    problems.push('Blocked request: ' + url)
    return route.abort()
  })
  await context.routeWebSocket(url => url.origin !== origin.replace('http:', 'ws:'), socket => {
    problems.push('Blocked WebSocket: ' + socket.url())
    socket.close()
  })
  // HTTP interception does not cover ICE. Reject servers before Chromium sees them,
  // and accept only host candidates on interfaces belonging to this machine.
  await context.addInitScript(ips => {
    function block(reason) {
      console.error('Blocked ICE: ' + reason)
      throw new Error(reason)
    }
    function check(config) {
      if (config?.iceServers?.length) block('nonempty iceServers')
    }
    function candidate(line) {
      if (!line) return
      const parts = line.trim().split(/\s+/)
      if (parts[7] !== 'host' || !ips.includes(parts[4])) block('nonlocal candidate ' + line)
    }
    window.links = []
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config) {
        check(config)
        super(config)
        window.links.push(this)
      }
      setConfiguration(config) { check(config); return super.setConfiguration(config) }
      setRemoteDescription(desc) {
        for (const line of desc.sdp.split('\n')) if (line.startsWith('a=candidate:')) candidate(line)
        return super.setRemoteDescription(desc)
      }
      addIceCandidate(ice) { candidate(ice?.candidate); return super.addIceCandidate(ice) }
    }
  }, localIPs)
}

async function checkLink(page) {
  const link = await page.evaluate(async () => {
    const pc = window.links.find(c => c.connectionState === 'connected')
    if (!pc) return
    const stats = await pc.getStats()
    const all = [...stats.values()]
    const pair = stats.get(all.find(s => s.type === 'transport')?.selectedCandidatePairId)
    const channels = all.filter(s => s.type === 'data-channel' && s.state === 'open')
    return {
      servers: pc.getConfiguration().iceServers.length,
      candidates: [pair?.localCandidateId, pair?.remoteCandidateId].map(id => stats.get(id)?.candidateType),
      sent: channels.reduce((sum, s) => sum + s.messagesSent, 0),
      received: channels.reduce((sum, s) => sum + s.messagesReceived, 0),
    }
  })
  assert.ok(link, 'Missing connected WebRTC peer')
  assert.equal(link.servers, 0)
  assert.ok(link.candidates.every(t => t === 'host' || t === 'prflx'))
  assert.ok(link.sent > 0 && link.received > 0, 'No bidirectional data channel traffic')
  return link
}

async function enter(page, name, status) {
  await page.locator('.tc-row').getByText(status + ' · 2 players / 6', { exact: true }).waitFor()
  const roster = page.locator('.tc-roster')
  assert.deepEqual((await roster.locator('bdi').allTextContents()).sort(), ['Delta', 'Kilo'])
  assert.equal(await roster.locator('li:has(em) bdi').textContent(), name)
  await page.bringToFront()
  await button(page, 'Enter match').click()
  await page.waitForFunction(() => document.pointerLockElement?.matches('canvas.game-canvas'))
  await page.keyboard.press('b')
  const buy = page.getByRole('dialog', { name: 'Buy menu' })
  await buy.waitFor()
  assert.equal(await buy.locator('.money').textContent(), '$800')
  await page.keyboard.press('1') // The armor shortcut in the locked buy menu.
  await buy.getByRole('status').filter({ hasText: 'Armor purchased' }).waitFor()
  await buy.locator('.money').filter({ hasText: /^\$150$/ }).waitFor()
  await page.locator('[aria-label="Armor 100"]').waitFor()
  await page.keyboard.press('Space')
  await buy.waitFor({ state: 'hidden' })
}

async function leave(page) {
  if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
  await button(page, 'Leave to lobby').click()
  await button(page, 'Play solo').waitFor()
  await button(page, 'Multiplayer').click()
  await button(page, 'Create room').waitFor()
  assert.ok(await button(page, 'Join room').isEnabled())
}

async function play(context, origin) {
  const host = await context.newPage()
  const guest = await context.newPage()
  pages.push(host, guest)
  for (const page of pages) {
    page.on('pageerror', e => problems.push(e.stack ?? e.message))
    page.on('console', msg => { if (msg.type() === 'error') problems.push(msg.text()) })
  }
  await host.goto(origin)
  await button(host, 'Multiplayer').click()
  await host.getByLabel('Callsign').fill('Kilo')
  await button(host, 'Create room').click()
  const code = await host.locator('.tc-id strong').textContent()
  assert.match(code, /^[A-HJKMNP-TV-Z2-9]{5}$/)
  if (process.argv.includes('--recovery')) {
    await guest.goto(origin)
    await button(guest, 'Play solo').waitFor()
    const missing = code === 'ZZZZ9' ? 'AAAA2' : 'ZZZZ9'
    // Replacing a fragment in the same tab must also replace the prefilled code.
    await guest.goto(origin + '/#room=BBBB3')
    await guest.waitForFunction(() => document.querySelector('input[placeholder="ABCDE"]')?.value === 'BBBB3')
    assert.equal(await button(guest, 'Join room').isVisible(), true)
    await guest.goto(origin + '/#room=' + missing)
    await guest.waitForFunction(value => document.querySelector('input[placeholder="ABCDE"]')?.value === value, missing)
    await button(guest, 'Join room').click()
    await guest.getByText('Could not connect to the room.').waitFor({ timeout: 20000 })
    await button(guest, 'Lobby').click()
    await button(guest, 'Play solo').waitFor()
  }
  await guest.goto(origin + '/#room=' + code)
  await guest.waitForFunction(value => document.querySelector('input[placeholder="ABCDE"]')?.value === value, code)
  assert.equal(await guest.getByLabel('Room code', { exact: true }).inputValue(), code)
  await guest.getByLabel('Callsign').fill('Delta')
  await button(guest, 'Join room').click()
  // Chrome grants pointer lock to one tab at a time. The host keeps simulating
  // online while its settings are open.
  await enter(host, 'Kilo', 'Hosting')
  await host.keyboard.press('Escape')
  await button(host, 'Leave to lobby').waitFor()
  await enter(guest, 'Delta', 'Joined')
  const live = await Promise.all(pages.map(async page => {
    await page.waitForFunction(() => window.__tcStrike.phase === 'live')
    const game = await state(page)
    assert.ok(game.tick < rules.tickRate * rules.round.buySec, 'Buy clock expired before ready')
    return game
  }))
  console.log('Room', code, 'both bought armor and readied, live:', live)

  const start = await guest.locator('.radar-player').getAttribute('transform')
  const ammo = Number(await guest.locator('[data-ammo]').textContent())
  await guest.keyboard.down('w')
  await guest.mouse.click(420, 320, { delay: 100 })
  await guest.waitForFunction(({ start, ammo }) => {
    const position = s => s.match(/translate\(([^ ]+) ([^)]+)\)/).slice(1).map(Number)
    const [x, y] = position(start)
    const [u, v] = position(document.querySelector('.radar-player').getAttribute('transform'))
    const mag = document.querySelector('[data-ammo]')
    return Math.hypot(u - x, v - y) > 1 && mag && Number(mag.textContent) < ammo
  }, { start, ammo }, { timeout: 5000 })
  await guest.keyboard.up('w')
  await Promise.all(pages.map((page, i) => page.waitForFunction(
    tick => window.__tcStrike.tick > tick + 64, live[i].tick)))
  const after = Number(await guest.locator('[data-ammo]').textContent())
  assert.ok(after < ammo, 'The shot did not persist after more snapshots')
  const metrics = await guest.evaluate(() => window.roomMetrics())
  assert.ok(metrics.inputs.acked > 0 && metrics.snapshots.applied > 1 && metrics.events.received > 0)
  assert.deepEqual(metrics.commands, { sent: 2, answered: 1, unanswered: 0 })
  console.log('Guest moved >1 m, ammo', ammo, '->', after, '| snapshots', metrics.snapshots.applied,
    '| acknowledged inputs', metrics.inputs.acked, '| RTC', await Promise.all(pages.map(checkLink)))

  await leave(host)
  const strip = guest.locator('.room')
  await strip.getByText('Hosting', { exact: true }).waitFor()
  await strip.getByText('1 player', { exact: true }).waitFor()
  assert.equal(await strip.locator('strong').textContent(), code)
  const migration = await guest.evaluate(() => window.roomMetrics().migrations.at(-1))
  assert.equal(migration?.epoch, 1)
  assert.equal(migration.role, 'host')
  assert.notEqual(migration.from, migration.to)
  await guest.waitForFunction(tick => window.__tcStrike.tick > tick + 16, (await state(guest)).tick)
  await leave(guest)
  console.log('Guest became host at epoch 1 and kept ticking. Both lobbies usable.')
}

await mkdir(out, { recursive: true })
const cacheDir = await mkdtemp(resolve(out, 'vite-'))
let site, browser
try {
  site = await createServer({
    root, cacheDir, configLoader: 'runner', logLevel: 'error', plugins: [localNetwork],
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, forwardConsole: false },
  })
  await site.listen()
  const origin = 'http://127.0.0.1:' + site.httpServer.address().port
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: [
    '--disable-features=WebRtcHideLocalIpsWithMdns', '--disable-background-networking', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ] })
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1120, height: 720 } })
  context.setDefaultTimeout(15000)
  await isolate(context, origin)
  await play(context, origin)
  await context.close()
  assert.deepEqual(problems, [])
  console.log('rooms-smoke OK | Chrome', browser.version(), '| no outside requests or ICE servers')
} catch (error) {
  console.error(error, problems)
  for (const page of pages) if (!page.isClosed()) {
    console.error(page.url(), await state(page).catch(() => null), await page.locator('body').innerText({ timeout: 2000 }).catch(() => ''))
  }
  process.exitCode = 1
} finally {
  await browser?.close()
  await site?.close()
  await rm(cacheDir, { recursive: true, force: true })
}
