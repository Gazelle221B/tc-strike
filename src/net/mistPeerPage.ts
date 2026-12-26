import { MistLab } from './mistLab'
import { MistPeer } from './mistPeer'
import type { PeerOptions } from './mistPeer'

declare global {
  interface Window {
    /** Set by a peer frame once its simulation is ready. */
    mistPeer?: Promise<MistPeer>
    /** Set when the page is opened without a peer, for scripts and the browser console. */
    MistLab?: typeof MistLab
  }
}

const config = new URLSearchParams(location.hash.slice(1)).get('peer')
if (config) window.mistPeer = MistPeer.create(JSON.parse(config) as PeerOptions)
else window.MistLab = MistLab
