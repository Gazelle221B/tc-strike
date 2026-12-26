// Dependency-free Nostr relay bound to 127.0.0.1. It never dials out and writes nothing to disk.
//   node scripts/mist-relay.mjs [port]
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const maxFrame = 256 * 1024

function encodeFrame(opcode, payload) {
  const length = payload.length
  const header = length < 126 ? Buffer.from([0x80 | opcode, length])
    : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127, 0, 0, 0, 0]), Buffer.from(Uint32Array.of(length).buffer).swap32()])
  return Buffer.concat([header, payload])
}

/** Reads client frames (always masked) and calls back with complete messages. */
function frameReader(onMessage, onControl, onError) {
  let buffer = Buffer.alloc(0)
  let parts = []
  let size = 0
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const final = Boolean(buffer[0] & 0x80)
      const opcode = buffer[0] & 15
      let length = buffer[1] & 127
      let at = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      if (!(buffer[1] & 0x80) || size + length > maxFrame) return onError()
      if (buffer.length < at + 4 + length) return
      const mask = buffer.subarray(at, at + 4)
      const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + length))
      for (let i = 0; i < length; i++) payload[i] ^= mask[i & 3]
      buffer = buffer.subarray(at + 4 + length)
      if (opcode >= 8) {
        onControl(opcode, payload)
        continue
      }
      parts.push(payload)
      size += length
      if (final) {
        onMessage(Buffer.concat(parts).toString('utf8'))
        parts = []
        size = 0
      }
    }
  }
}

/** `RelayPeer` comes from src/net/nostrRelay.ts so the browser and Node relays share one implementation. */
export async function startRelay(RelayPeer, port = 0) {
  const peers = new Map()
  const stats = { connections: 0, events: 0 }
  const server = createServer((_, response) => response.writeHead(426).end())
  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key']
    if (!key) return socket.destroy()
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    socket.setNoDelay(true)
    stats.connections++
    const peer = new RelayPeer((frame) => { if (socket.writable) socket.write(encodeFrame(1, Buffer.from(frame))) }, (event) => {
      stats.events++
      for (const other of peers.values()) other.deliver(event)
    }, () => {
      for (const { announcement } of peers.values()) if (announcement) peer.deliver(announcement)
    })
    peers.set(socket, peer)
    socket.on('data', frameReader((text) => peer.receive(text), (opcode, payload) => {
      if (opcode === 9) socket.write(encodeFrame(10, payload))
      if (opcode === 8) socket.end(encodeFrame(8, payload))
    }, () => socket.destroy()))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => peers.delete(socket))
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', done)
  })
  return {
    url: 'ws://127.0.0.1:' + server.address().port, stats,
    close: () => new Promise((done) => {
      for (const socket of peers.keys()) socket.destroy()
      server.close(done)
    }),
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { createServer: createVite } = await import('vite')
  const vite = await createVite({ root: fileURLToPath(new URL('../', import.meta.url)), logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  const { RelayPeer } = await vite.ssrLoadModule('/src/net/nostrRelay.ts')
  await vite.close()
  const relay = await startRelay(RelayPeer, Number(process.argv[2] ?? 7777))
  console.log('Local mist relay: ' + relay.url + ' (loopback only, Ctrl+C to stop)')
}
