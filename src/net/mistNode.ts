import { mistSignalingConfig } from './mistSignaling'
import { MistNode } from '@tik-choco/mistlib-web'

const storageKey = 'tc-strike:node-id'
export type MistListener = (type: number, fromId: string, payload: unknown, roomId: string) => void

let shared: Promise<{ node: MistNode; id: string }> | undefined
const listeners = new Set<MistListener>()

function tabId() {
  try {
    const saved = sessionStorage.getItem(storageKey)
    if (saved && /^[A-Za-z0-9_-]{1,96}$/.test(saved)) return saved
  } catch { /* Storage can be disabled. */ }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')
  try { sessionStorage.setItem(storageKey, id) } catch { /* Use an in-memory ID. */ }
  return id
}

export function mistNode() {
  return shared ??= (async () => {
    const id = tabId()
    const config = mistSignalingConfig()
    // The pinned 0.7.1 engine supports the vendored Nostr settings via "nostr".
    const node = new MistNode(id, { ...config, signaling: { ...config.signaling, mode: 'nostr' }, aoiRange: 1000 })
    node.onEvent((type, fromId, payload, roomId) => {
      for (const receive of listeners) receive(type, fromId, payload, roomId)
    })
    await node.init()
    return { node, id }
  })()
}

export function listenToMist(listener: MistListener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
