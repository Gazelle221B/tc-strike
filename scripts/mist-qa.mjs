// Plays a 3v3 between real mistlib peers in headless Chromium and checks what they measured.
//   node scripts/mist-qa.mjs [--peers 2..6] [--relay] [--build] [--rush] [--seconds 10] [--out file.json]
// --relay  signals through a WebSocket relay on 127.0.0.1 instead of inside the browser
// --build  tests a production bundle instead of the Vite dev server
// --rush   crashes the host right after a player returned, before that player has all its direct links
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { build, createServer, preview } from 'vite'
import { startRelay } from './mist-relay.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const { values: args } = parseArgs({ options: {
  peers: { type: 'string', default: '6' }, seconds: { type: 'string', default: '10' },
  relay: { type: 'boolean', default: false }, build: { type: 'boolean', default: false },
  rush: { type: 'boolean', default: false }, out: { type: 'string' },
} })
const peers = Number(args.peers)
const seconds = Number(args.seconds)
assert.ok(Number.isInteger(peers) && peers >= 2 && peers <= 6, '--peers takes 2 to 6')
const pagePath = '/src/net/mist-peer.html'
const problems = []
const outside = []
/** Also saved when a check fails, together with the error. */
let evidence = {}
const cleanup = []
// Other dev servers and builds of this project may be running, so nothing is shared with them.
const cacheDir = resolve(root, 'test-results', 'mist-cache-' + process.pid)
cleanup.push(() => rm(cacheDir, { recursive: true, force: true }))

async function serve() {
  const server = { host: '127.0.0.1', port: 0, strictPort: false }
  if (args.build) {
    const outDir = resolve(root, 'test-results', 'mist-dist-' + process.pid)
    cleanup.push(() => rm(outDir, { recursive: true, force: true }))
    // Vite would add an inline input to the project's own entries, so a plugin replaces them.
    const onlyPeerPage = { name: 'only-peer-page', config: (config) => {
      config.build.rolldownOptions.input = resolve(root, '.' + pagePath)
    } }
    await build({ root, cacheDir, logLevel: 'error', plugins: [onlyPeerPage], build: { outDir, emptyOutDir: true, rolldownOptions: {} } })
    const site = await preview({ root, cacheDir, logLevel: 'error', build: { outDir }, preview: server })
    cleanup.unshift(() => site.close())
    return site.httpServer.address().port
  }
  // Other people may be editing the project, so file changes must not reload a running match.
  const site = await createServer({ root, cacheDir, logLevel: 'error', server: { ...server, hmr: false, watch: null } })
  cleanup.unshift(() => site.close())
  await site.listen()
  return site.httpServer.address().port
}

async function relay() {
  const vite = await createServer({ root, cacheDir, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null } })
  const { RelayPeer } = await vite.ssrLoadModule('/src/net/nostrRelay.ts')
  await vite.close()
  const started = await startRelay(RelayPeer)
  cleanup.push(started.close)
  return started
}

/** Reads the peer connections mistlib created, straight from the browser's WebRTC statistics. */
async function peerLinks(page) {
  const links = []
  for (const frame of page.frames()) {
    links.push(...await frame.evaluate(async () => {
      const found = []
      for (const { connection, iceServers } of window.rtcLinks ?? []) {
        if (connection.connectionState !== 'connected') continue
        const stats = new Map((await connection.getStats()).entries())
        const all = [...stats.values()]
        const pair = stats.get(all.find((s) => s.type === 'transport')?.selectedCandidatePairId)
        found.push({
          iceServers, protocol: stats.get(pair?.localCandidateId)?.protocol, rttMs: pair?.currentRoundTripTime * 1000,
          candidates: [stats.get(pair?.localCandidateId)?.candidateType, stats.get(pair?.remoteCandidateId)?.candidateType],
          channels: all.filter((s) => s.type === 'data-channel').map((s) => s.label + ':' + s.messagesReceived),
        })
      }
      return found
    }))
  }
  return links
}

const ms = (value) => value === undefined ? '-' : value.toFixed(1)
const spread = (d) => d ? 'p50 ' + ms(d.p50) + ' / p95 ' + ms(d.p95) + ' / max ' + ms(d.max) + ' ms (n=' + d.count + ')' : 'no samples'

function checkRoom(report, epoch) {
  const active = report.peers.filter((p) => p.info && p.info.status !== 'offline')
  const hosts = active.filter((p) => p.info.status === 'host')
  assert.equal(hosts.length, 1, hosts.length + ' hosts')
  const [host] = hosts
  assert.deepEqual(host.info.members.filter((m) => !m.bot).map((m) => m.id).sort(), active.map((p) => p.id).sort(), 'the roster lists other people')
  for (const { info, id } of active) {
    assert.equal(info.hostId, host.id)
    assert.equal(info.epoch, epoch)
    assert.equal(info.humans, active.length)
    assert.equal(info.members.length, 6, '3v3 always has six slots')
    assert.deepEqual(info.members, host.info.members, 'rosters differ')
    assert.equal(info.members.find((m) => m.slot === info.localSlot)?.id, id)
  }
  return { host, clients: active.filter((p) => p !== host) }
}

async function run() {
  const started = args.relay ? await relay() : undefined
  const origin = 'http://127.0.0.1:' + await serve()
  const browser = await chromium.launch({
    channel: 'chromium', headless: true,
    // Plain host addresses instead of mDNS names, so not even a LAN multicast is needed.
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--disable-background-networking'],
  })
  cleanup.unshift(() => browser.close())
  const context = await browser.newContext()
  const local = (url) => ['127.0.0.1', ''].includes(new URL(url).hostname)
  await context.route((url) => !local(url.href), (route) => {
    outside.push(route.request().url())
    return route.abort()
  })
  await context.routeWebSocket((url) => !local(url.href), (socket) => {
    outside.push(socket.url())
    socket.close()
  })
  await context.addInitScript(() => {
    window.rtcLinks = []
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, { construct(Target, params) {
      const connection = new Target(...params)
      window.rtcLinks.push({ connection, iceServers: params[0]?.iceServers?.length ?? 0 })
      return connection
    } })
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => problems.push(error.stack ?? String(error)))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()) })
  await page.goto(origin + pagePath)
  await page.waitForFunction(() => window.MistLab)
  evidence = { peers, signaling: args.relay ? 'loopback-nostr' : 'in-page-nostr', bundle: args.build ? 'production' : 'dev',
    browser: 'Chromium ' + browser.version() }
  const report = () => page.evaluate(() => window.lab.report())
  // mistlib adds direct links over several seconds and relays messages between peers until then.
  const allLinks = peers * (peers - 1)
  const linksWithin = async (timeout) => {
    const deadline = Date.now() + timeout
    for (;;) {
      const links = await peerLinks(page)
      if (links.length >= allLinks || Date.now() >= deadline) return links
      await page.waitForTimeout(100)
    }
  }

  // 0. A start that is cancelled or runs out of time leaves nothing behind.
  evidence.abandoned = await page.evaluate(async (peers) => {
    const attempt = async (timeoutMs, cancelAfter) => {
      const cancel = new AbortController()
      const began = performance.now()
      const starting = window.MistLab.start({ peers, pageUrl: location.pathname, signal: cancel.signal }, timeoutMs)
      if (cancelAfter !== undefined) setTimeout(() => cancel.abort(), cancelAfter)
      const error = await starting.then(() => 'started', (e) => e.name)
      return { error, ms: performance.now() - began, frames: document.querySelectorAll('iframe').length }
    }
    return [await attempt(60_000, 30), await attempt(60_000, 1000), await attempt(50)]
  }, peers)
  assert.deepEqual(evidence.abandoned.map((a) => [a.error, a.frames]), [['AbortError', 0], ['AbortError', 0], ['TimeoutError', 0]])
  for (const { ms } of evidence.abandoned) assert.ok(ms < 4000, 'giving up took ' + ms + ' ms')

  // 1. Every peer finds the host and shares one roster.
  await page.evaluate(async ({ peers, relayUrl }) => {
    window.lab = await window.MistLab.start({ peers, relayUrl, pageUrl: location.pathname })
  }, { peers, relayUrl: started?.url })
  const opening = await report()
  checkRoom(opening, 0)
  evidence.start = opening.convergences

  // 2. A match runs over the links that mistlib opened.
  await page.waitForTimeout(seconds * 1000)
  await page.waitForFunction(() => window.lab.report().combatEventMs?.count >= 5, undefined, { timeout: 45_000 })
  const match = await report()
  evidence.match = match
  const { host, clients } = checkRoom(match, 0)
  const links = await linksWithin(10_000)
  assert.ok(links.length >= 2 * (peers - 1), 'only ' + links.length + ' WebRTC link ends')
  for (const link of links) {
    assert.equal(link.iceServers, 0)
    assert.deepEqual(link.candidates.filter((type) => type !== 'host' && type !== 'prflx'), [], 'a link left the machine')
  }
  assert.ok(host.metrics.payload.received.messages > 0 && host.metrics.events.sent > 0)
  for (const { info, metrics: m, name } of clients) {
    assert.deepEqual(info.transport, { engine: 'mistlib', signaling: evidence.signaling })
    assert.ok(m.snapshots.applied > seconds * 24, name + ' applied only ' + m.snapshots.applied + ' snapshots')
    assert.ok(m.snapshots.gapMs.p95 < 100, name + ' snapshot gap p95 ' + m.snapshots.gapMs.p95)
    assert.ok(m.inputs.acked > 0 && m.ackRttMs.p50 < 150, name + ' ack RTT ' + m.ackRttMs?.p50)
    assert.ok(m.events.received > 0, name + ' received no events')
    assert.equal(m.drops.rateLimited, 0, name + ' hit a rate limit')
    assert.equal(m.commands.unanswered, 0, name + ' lost a purchase')
  }
  // A player who joined after the buy time has not bought anything yet. For the others READY
  // only went out once the auto-buy was answered.
  const buyers = clients.filter(({ metrics: { commands } }) => commands.sent)
  assert.ok(buyers.length, 'nobody bought anything')
  for (const { name, metrics: { commands } } of buyers)
    assert.ok(commands.answered > 0 && commands.sent >= 2, name + ' bought without an answer: ' + JSON.stringify(commands))
  assert.ok(match.combatEventMs.p50 < 60, 'combat events took ' + match.combatEventMs.p50 + ' ms')
  evidence.links = links
  evidence.possibleLinks = allLinks

  // 3. A player leaves and returns to the same match.
  const guest = peers - 1
  await page.evaluate((i) => window.lab.leave(i), guest)
  assert.equal((await report()).peers[guest].info.status, 'offline')
  if (peers > 2) {
    await page.evaluate(() => window.lab.settled())
    checkRoom(await report(), 0)
  }
  await page.evaluate(async (i) => {
    await window.lab.rejoin(i)
    await window.lab.settled()
  }, guest)
  evidence.rejoin = (await report()).peers[guest].metrics.acquisition
  checkRoom(await report(), 0)

  // 4. The host crashes without a goodbye, then (with enough peers) its successor leaves properly.
  evidence.linksAtCrash = (await linksWithin(args.rush ? 0 : 10_000)).length
  evidence.migrations = []
  const migrate = async (kind, epoch) => {
    const lost = checkRoom(await report(), epoch - 1).host.id
    const agreed = await page.evaluate(async (kind) => {
      await window.lab[kind](window.lab.hostIndex)
      return window.lab.settled()
    }, kind)
    assert.equal(agreed.epoch, epoch)
    assert.notEqual(agreed.hostId, lost)
    // While players still disagree, several may host. Only the closed records say who won.
    await page.waitForFunction(() => window.lab.report().peers.every((p) => !p.info || p.info.status === 'offline' ||
      !p.metrics.recovery), undefined, { timeout: 10_000 })
    const after = await report()
    const { host, clients } = checkRoom(after, epoch)
    assert.equal(host.id, agreed.hostId, 'the host changed again')
    const { convergedMs, cause } = after.convergences.at(-1)
    assert.equal(cause, kind)
    const rows = [host, ...clients].map((p) => ({ name: p.name, id: p.id, ...p.metrics.migrations.at(-1) }))
    for (const [i, row] of rows.entries()) {
      assert.deepEqual([row.from, row.to, row.epoch, row.role], [lost, host.id, epoch, i ? 'client' : 'host'], row.name + ' recorded another outcome')
      assert.ok(row.superseded.every((s) => s.to === row.id && s.recoverMs <= row.recoverMs), row.name + ' lists a wrong claim')
      assert.ok(row.recoverMs <= convergedMs + 50, row.name + ' recovered after the room had converged')
    }
    assert.ok(rows[0].convergedMs >= rows[0].recoverMs, 'converged before hosting')
    evidence.migrations.push({ kind, epoch, from: lost, to: host.id, convergedMs, peers: rows })

    if (!clients.length) return
    // Events of the new epoch only: a stale twin would show up as an absurd delay.
    await page.waitForFunction(() => window.lab.report().eventMs?.count >= 5, undefined, { timeout: 45_000 })
    const { eventMs } = await report()
    assert.ok(eventMs.max < 1000, 'an event took ' + eventMs.max + ' ms after the migration')
    evidence.migrations.at(-1).eventMs = eventMs
  }
  await migrate('crash', 1)
  if (peers > 3) await migrate('leave', 2)

  await page.evaluate(() => window.lab.stop())
  assert.equal(await page.locator('iframe').count(), 0)
  assert.deepEqual(outside, [], 'something tried to leave this machine')
  assert.deepEqual(problems, [])

  console.log('mist-qa OK | ' + peers + ' mistlib peers | ' + evidence.signaling + ' | ' + evidence.bundle + ' | ' + evidence.browser)
  console.log('  WebRTC link ends: ' + links.length + ' of ' + allLinks + ' (' + evidence.linksAtCrash + ' when the host crashed), local host candidates only, 0 ICE servers')
  console.log('  Combat event, host simulation -> client: ' + spread(match.combatEventMs))
  console.log('  Any event,    host simulation -> client: ' + spread(match.eventMs))
  for (const { name, metrics: m } of clients) console.log('  ' + name + ': playable after ' + ms(m.acquisition.playableMs) + ' ms | input ack ' +
    spread(m.ackRttMs) + ' | link RTT ' + ms(m.linkRttMs) + ' ms | snapshots ' + m.snapshots.applied + ' (missed ' + m.snapshots.missed +
    ', gap p95 ' + ms(m.snapshots.gapMs.p95) + ' ms) | events ' + m.events.received + ' in ' + m.events.receivedBatches)
  console.log('  Rejoin: playable after ' + ms(evidence.rejoin.playableMs) + ' ms')
  for (const { kind, epoch, convergedMs, peers: rows } of evidence.migrations) {
    console.log('  Host ' + kind + ' -> epoch ' + epoch + ': all ' + rows.length + ' survivors in one match after ' + ms(convergedMs) + ' ms')
    for (const row of rows) console.log('    ' + row.name + ' as ' + row.role + ' | noticed after ' + ms(row.detectMs) + ' ms, playing ' +
      ms(row.recoverMs) + ' ms later' + row.superseded.map((s) => ' | gave up its own claim made after ' + ms(s.recoverMs) + ' ms').join(''))
  }
}

try {
  await run()
} catch (error) {
  console.error(error)
  if (problems.length) console.error('Page errors:\n' + problems.join('\n'))
  if (outside.length) console.error('Outside addresses:\n' + outside.join('\n'))
  process.exitCode = 1
  evidence.error = String(error)
} finally {
  if (args.out) {
    await mkdir(dirname(resolve(args.out)), { recursive: true })
    await writeFile(resolve(args.out), JSON.stringify(evidence, null, 2) + '\n')
  }
  for (const close of cleanup) await close()
}
