import { Activity, ArrowLeft, ArrowRight, ArrowUpRight, AudioLines, BookOpen, ChevronRight,
  CirclePlay, Copy, Crosshair, Cpu, Headphones, Layers3, Network, Radio, Settings2,
  Shield, Users, VolumeX, X } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { roomCode } from '../net/room'
import type { RoomInfo } from '../net/room'
import type { Settings } from '../game/settings'
import type { Backend } from '../render/renderer'
import { Insignia, Wordmark } from './Brand'
import { playerCount, roomStatus } from './Hud'
import { FieldGuide } from './FieldGuide'
import type { Destination } from './entry'
import './lobby.css'

export type LobbyProps = {
  invite?: string
  backend: Backend
  room: RoomInfo
  pending: boolean
  error: string
  canBuy: boolean
  start: () => void
  openBuy: () => void
  host: () => void
  leave: () => void
  join: (code: string) => void
  settings: Settings
  update: (patch: Partial<Settings>) => void
  go: (next: Destination) => void
  page: Destination
  music: boolean
  toggleMusic: () => void
}

const labs = [
  ['graphics', '01', 'Rendering', 'Fly through the same scene twice. Compare SDF ray marching with mesh effects.', Layers3],
  ['compute', '02', 'Simulation', 'Run parallel 64 Hz matches in WebAssembly and check the state hashes.', Cpu],
  ['network', '03', 'Mist network', 'Connect up to six local peers. Measure traffic, then pull the host.', Network],
  ['sound', '04', 'Sound stage', 'Explore the soundtrack, radio calls and frequency spectrum.', AudioLines],
] as const

export function Lobby({ backend, room, invite, start, pending, error, canBuy, openBuy, host, join, leave,
  settings, update, go, page, music, toggleMusic }: LobbyProps) {
  const [code, setCode] = useState(invite ?? '')
  const [name, setName] = useState(settings.name)
  const [message, setMessage] = useState('')
  const back = useRef<HTMLButtonElement>(null)
  const active = room.status === 'host' || room.status === 'client'
  const busy = room.status === 'connecting' || room.status === 'joining' || room.status === 'migrating'
  const network = active || busy
  const home = page === 'home'
  const isLab = page === 'lab'
  const blocked = pending || busy
  const label = active ? 'Enter match' : 'Play solo'
  const surface = import.meta.env.BASE_URL + 'media/'
  const touch = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches

  useLayoutEffect(() => {
    if (!invite) return
    setCode(invite)
    setMessage('')
  }, [invite])

  useLayoutEffect(() => {
    if (!home) back.current?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing) return
      if (e.code === 'Escape' && !home) { e.preventDefault(); go('home') }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement) return
      if (home && e.code === 'Enter' && !blocked) { e.preventDefault(); start() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [home, blocked, start, go])

  const connect = (creating: boolean) => {
    const normalized = roomCode(code)
    if (!creating && !normalized) { setMessage('Use the five letters or digits on the invite.'); return }
    update({ name })
    setMessage('')
    if (creating) host()
    else join(normalized!)
  }
  const copy = async (link: boolean) => {
    if (!room.code) return
    const invite = new URL('__TAURI_INTERNALS__' in window ? 'https://gazelle221b.github.io/tc-strike/' : location.href)
    invite.search = ''
    invite.hash = 'room=' + room.code
    try {
      await navigator.clipboard.writeText(link ? invite.href : room.code)
      setMessage(link ? 'Invite link copied.' : 'Room code copied.')
    } catch { setMessage('Share the code ' + room.code + ' to invite a player.') }
  }
  const launch = <button class="tc-launch" type="button" onClick={start} disabled={blocked}>
    <span>{pending ? 'Connecting…' : label}</span><ArrowRight aria-hidden="true" />
  </button>

  return <section class={'tc-lobby ' + (home ? 'tc-home' : 'tc-inner tc-' + page)} aria-label="Lobby">
    <div class="tc-art" style={{ backgroundImage: 'url("' + surface + (home || page === 'squad' ? 'strike' : 'port') + '.webp")' }} />
    <header class="tc-top">
      <button class="tc-sign" aria-label="Home" onClick={() => go('home')}><Insignia /></button>
      <nav aria-label="Modes">
        <button aria-current={home ? 'page' : undefined} onClick={() => go('home')}>Play</button>
        <button disabled={network} onClick={() => go('showmatch')}><CirclePlay />Showmatch</button>
        <button disabled={network} onClick={() => go('armory')}>Armory</button>
        <button disabled={network} aria-current={isLab ? 'page' : undefined} onClick={() => go('lab')}>Proving ground</button>
        <button disabled={network} onClick={() => go('results')}>Replays</button>
      </nav>
      <div class="tc-tools">
        <button title={music ? 'Mute music' : 'Play music'} aria-label="Music" aria-pressed={music} onClick={toggleMusic}>
          {music ? <AudioLines /> : <VolumeX />}</button>
        <button title="Settings" aria-label="Settings" onClick={() => go('settings')}><Settings2 /></button>
      </div>
    </header>
    {home ? <div class="tc-center">
      <div class="tc-hero">
        <div class="tc-edition"><span class="tc-bars" />TACTICAL FPS <i /> 3 V 3</div>
        <h1><Wordmark /></h1>
        <p class="tc-tagline">Every sound leaves a trace.</p>
        <div class="tc-select">
          {launch}
          <button class="tc-squad-button" onClick={() => go('squad')}>
            <Users />{network ? 'Room ' + (room.code ?? '') : 'Multiplayer'}<ChevronRight />
          </button>
          <div class="tc-subactions">
            <button disabled={network} onClick={() => go('range')}><Crosshair />Aim range</button>
            <button disabled={!canBuy || busy} onClick={openBuy}><Shield />Buy menu</button>
          </div>
        </div>
        {(error || room.message || busy || touch) && <div class="tc-feedback" role="status">
          {error || room.message || (busy ? roomStatus(room) : 'Matches need a keyboard and mouse. Try Showmatch on touch screens.')}
        </div>}
      </div>
      <button class="tc-map-ticket" onClick={() => go('guide')}>
        <span><span class="tc-caption">FIELD GUIDE <ArrowUpRight /></span><strong>Mist Yard</strong></span>
        <img width="96" height="64" src={surface + 'port.webp'} alt="" />
      </button>
    </div> : <div class="tc-body">
      <button class="tc-back" ref={back} onClick={() => go('home')}><ArrowLeft />Lobby</button>
      {page === 'squad' && <div class="tc-sheet">
        <span class="tc-eyebrow"><Radio />MIST NETWORK</span><h2>Multiplayer</h2>
        {active && room.code ? <>
          <div class="tc-id"><span>ROOM CODE</span><strong>{room.code}</strong><button aria-label="Copy room code" onClick={() => void copy(false)}><Copy /></button></div>
          <div class="tc-row"><b>{roomStatus(room)} · {playerCount(room.humans)} / 6</b>
            <button onClick={() => void copy(true)}>Copy invite link <ArrowUpRight /></button></div>
          <ul class="tc-roster">{room.members.filter(p => !p.bot).map(m => <li key={m.slot}>
            <span>{m.team ? 'DEF' : 'ATK'}</span><bdi>{m.name}</bdi>{m.slot === room.localSlot && <em>YOU</em>}</li>)}</ul>
          {launch}
        </> : busy ? <p role="status">{roomStatus(room)}</p> : <>
          <label class="tc-input">Callsign<input maxLength={16} autoComplete="off" spellcheck={false} value={name}
            onInput={e => setName(e.currentTarget.value)} /></label>
          <form class="tc-form" onSubmit={e => { e.preventDefault(); connect(false) }}>
            <label class="tc-input">Room code<input value={code} required placeholder="ABCDE" maxLength={5} autoComplete="off" spellcheck={false}
              onInput={e => { setCode(e.currentTarget.value.toUpperCase()); setMessage('') }} /></label>
            <button type="submit">Join room <ArrowRight /></button>
          </form>
          <button class="tc-launch" onClick={() => connect(true)}>Create room <Users /></button>
        </>}
        {network && <button class="tc-leave" onClick={() => { leave(); setMessage('') }}><X />{busy ? 'Cancel' : 'Leave room'}</button>}
        {(message || room.message || error) && <p role="status" class="tc-feedback">{message || room.message || error}</p>}
        <p class="tc-note">Private match by invite. Empty slots play as bots. Room discovery uses public Nostr relays.
          Players connect directly over WebRTC and may see each other’s network address. A room code is not a password.</p>
      </div>}
      {isLab && <div class="tc-labs">
        <span class="tc-eyebrow"><Activity />SYSTEMS TEST</span><h2>Proving ground</h2>
        <div class="tc-lanes">{labs.map(([route, id, title, desc, Icon]) =>
          <button key={route} onClick={() => go(route)}><small>{id}</small><Icon /><b>{title}</b><span>{desc}</span><ChevronRight /></button>)}</div>
        <p class="tc-note">Runs on this device. Results stay in this tab until you export them.</p>
      </div>}
      {page === 'guide' && <FieldGuide settings={settings} />}
      {page === 'credits' && <div class="tc-sheet tc-credits">
        <span class="tc-eyebrow"><Headphones />PRODUCTION</span><h2>Credits</h2>
        <h3>Echo Pier · Mist Yard</h3>
        <p>Original browser game by <a href="https://github.com/Gazelle221B/tc-strike" target="_blank" rel="noreferrer">Gazelle221B</a>. Powered by Rust, WebAssembly, Three.js, Preact and <a href="https://github.com/tik-choco" target="_blank" rel="noreferrer">tik-choco MistLib</a>.</p>
        <h3>Audio</h3><p>“Undertow” and sound effects · OpenAI Sound<br />
          “Breakwater” · <a href="https://acemusic.ai" target="_blank" rel="noreferrer">ACE Music</a> v1 Flash<br />
          Built with <a href="https://fish.audio" target="_blank" rel="noreferrer">Fish Audio</a> · Drama 3 · English commentary and radio voices in English and Japanese.</p>
        <h3>Art &amp; rendering</h3><p>AI-generated lobby illustration · OpenAI Image<br />AI-generated harbor illustration · MiniMax-H3-Image<br />
          Sky study · <a href="https://github.com/evroon/bevy-volumetric-clouds" target="_blank" rel="noreferrer">evroon / Bevy Volumetric Clouds</a></p>
        <p class="tc-note">Free technical demo. Generated music, voices and illustrations are bundled locally. No generation service is needed to play.</p>
      </div>}
    </div>}
    <footer class="tc-bottom">
      <div><b class="tc-light" />{backend === 'webgpu' ? 'WebGPU' : 'WebGL2'} <i /> 64 Hz <i /> {network ? roomStatus(room) : 'Local'}</div>
      <button onClick={() => go('guide')}><BookOpen />How to play</button>
      <button aria-label="Credits" onClick={() => go('credits')}>Credits<span class="tc-art-note"> · AI art &amp; audio</span></button>
    </footer>
  </section>
}
