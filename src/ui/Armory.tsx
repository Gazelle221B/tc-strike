import { ArrowLeft, ChevronLeft, ChevronRight, Layers, Move, RotateCcw, ZoomIn, ZoomOut } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { params } from '../game/sim'
import { playerNames } from '../lab/arena'
import './armory.css'

export type Inspection = {
  subject: 'operator' | 'weapon'; slot: number; weapon: number
  yaw: number; pitch: number; zoom: number; open: number; width: number; height: number; center: number
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const halcyon = Math.max(0, params.weapons.findIndex(w => w.name === 'Halcyon'))

export function Armory({ draw, back }: { draw: (view: Inspection) => void; back: () => void }) {
  const [subject, setSubject] = useState<Inspection['subject']>('operator')
  const [slot, setSlot] = useState(0)
  const [weapon, setWeapon] = useState(halcyon)
  const [zoom, setZoom] = useState(1)
  const [open, setOpen] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const current = useRef({ yaw: 0, pitch: 0, zoom: 1, open: 0 })
  const target = useRef({ yaw: 0, pitch: 0, zoom: 1, open: 0 })
  const view = useRef({ subject, slot, weapon })
  const painter = useRef(draw)
  const wake = useRef<() => void>(() => {})
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  painter.current = draw
  view.current = { subject, slot, weapon }

  useLayoutEffect(() => {
    const area = stage.current!
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let last = ''
    const render = () => {
      frame = 0
      let moving = false
      for (const key of ['yaw', 'pitch', 'zoom', 'open'] as const) {
        const gap = target.current[key] - current.current[key]
        if (reduced.matches || Math.abs(gap) < .0002) current.current[key] = target.current[key]
        else { current.current[key] += gap * .28; moving = true }
      }
      const box = area.getBoundingClientRect()
      const inspection: Inspection = { ...view.current, ...current.current,
        width: box.width, height: box.height, center: box.top + box.height / 2 }
      const next = JSON.stringify(inspection)
      if (next !== last) { painter.current(inspection); last = next }
      if (moving) frame = requestAnimationFrame(render)
    }
    wake.current = () => { if (!frame) frame = requestAnimationFrame(render) }
    const resize = new ResizeObserver(wake.current)
    resize.observe(area)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? area.clientHeight : 1)
      target.current.zoom = clamp(target.current.zoom * Math.exp(-delta * .0015), 1, 2.4)
      setZoom(target.current.zoom)
      wake.current()
    }
    area.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('resize', wake.current)
    reduced.addEventListener('change', wake.current)
    area.focus({ preventScroll: true })
    render()
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      area.removeEventListener('wheel', wheel)
      window.removeEventListener('resize', wake.current)
      reduced.removeEventListener('change', wake.current)
      pointers.current.clear()
      wake.current = () => {}
    }
  }, [])

  useLayoutEffect(() => {
    target.current.open = subject === 'weapon' && weapon && open ? 1 : 0
    wake.current()
  }, [subject, slot, weapon, draw, open])

  const changeZoom = (next: number) => {
    target.current.zoom = clamp(Math.round(next * 1e4) / 1e4, 1, 2.4)
    setZoom(target.current.zoom)
    wake.current()
  }
  const reset = () => {
    target.current = { yaw: 0, pitch: 0, zoom: 1, open: 0 }
    setZoom(1)
    setOpen(false)
    wake.current()
  }
  const selectMode = (next: Inspection['subject']) => { setSubject(next); reset() }
  const names = subject === 'operator' ? playerNames : params.weapons.map(w => w.name)
  const selected = subject === 'operator' ? slot : weapon
  const select = (index: number) => {
    if (subject === 'operator') setSlot(index)
    else { setWeapon(index); if (!index) setOpen(false) }
  }
  const step = (direction: number) => select((selected + direction + names.length) % names.length)

  return <section class="tc-armory" aria-label="Armory" onKeyUp={e => e.stopPropagation()} onKeyDown={e => {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); back() }
  }}>
    <header class="tc-armory-head">
      <button type="button" class="tc-armory-back" onClick={back}><ArrowLeft aria-hidden="true" />Lobby</button>
      <nav aria-label="Inspection mode">
        <button type="button" aria-pressed={subject === 'operator'} onClick={() => selectMode('operator')}>Operators</button>
        <button type="button" aria-pressed={subject === 'weapon'} onClick={() => selectMode('weapon')}>Weapons</button>
      </nav>
      <span class="tc-armory-label">ARMORY</span>
    </header>
    <div class="tc-armory-stage" ref={stage} tabIndex={0} role="group" aria-label="Model inspection"
      aria-describedby="tc-armory-instructions" onKeyDown={e => {
        if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return
        e.currentTarget.dataset.keyboard = 'true'
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') target.current.yaw += e.key === 'ArrowLeft' ? -.16 : .16
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') target.current.pitch = clamp(target.current.pitch + (e.key === 'ArrowUp' ? -.08 : .08), -.55, .55)
        else if (e.key === '+' || e.key === '=') changeZoom(target.current.zoom + .2)
        else if (e.key === '-') changeZoom(target.current.zoom - .2)
        else if (e.key === 'Home') reset()
        else return
        e.preventDefault(); e.stopPropagation(); wake.current()
      }} onPointerDown={e => {
        if (e.pointerType === 'mouse' && e.button !== 0) return
        delete e.currentTarget.dataset.keyboard
        e.preventDefault(); e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      }} onPointerMove={e => {
        const points = pointers.current
        const previous = points.get(e.pointerId)
        if (!previous) return
        const other = [...points.entries()].find(([id]) => id !== e.pointerId)?.[1]
        if (other) {
          const before = Math.hypot(previous.x - other.x, previous.y - other.y)
          const after = Math.hypot(e.clientX - other.x, e.clientY - other.y)
          if (before > 8) changeZoom(target.current.zoom * after / before)
        } else {
          target.current.yaw += (e.clientX - previous.x) * .009
          target.current.pitch = clamp(target.current.pitch + (e.clientY - previous.y) * .006, -.55, .55)
        }
        points.set(e.pointerId, { x: e.clientX, y: e.clientY }); wake.current()
      }} onPointerUp={e => {
        pointers.current.delete(e.pointerId)
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
      }} onPointerCancel={e => pointers.current.delete(e.pointerId)} onLostPointerCapture={e => pointers.current.delete(e.pointerId)} />
    <footer class="tc-armory-foot">
      <div class="tc-armory-details">
        <div class="tc-armory-title" aria-live="polite" aria-atomic="true">
          <span class={'tc-armory-side ' + (subject === 'operator' ? (slot < 3 ? 'atk' : 'def') : '')}>{subject === 'operator' ? (slot < 3 ? 'ATK' : 'DEF') : 'WEAPON'}</span>
          <h1>{names[selected]}</h1>
          <span class="tc-armory-count">{String(selected + 1).padStart(2, '0')} / {String(names.length).padStart(2, '0')}</span>
        </div>
        <div class="tc-armory-tools">
          {subject === 'weapon' && weapon > 0 && <button type="button" class="tc-armory-action" aria-pressed={open}
            onClick={() => setOpen(!open)}><Layers size={15} aria-hidden="true" />Action view</button>}
          {subject === 'operator' && <label class="tc-armory-held">Held weapon<select value={weapon} onChange={e => setWeapon(Number(e.currentTarget.value))}>
            {params.weapons.map((w, i) => <option key={w.name} value={i}>{w.name}</option>)}
          </select></label>}
          <div class="tc-armory-zoom" role="group" aria-label="View controls">
            <button type="button" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => changeZoom(zoom - .2)}><ZoomOut aria-hidden="true" /></button>
            <output aria-label="Zoom">{Math.round(zoom * 100)}%</output>
            <button type="button" aria-label="Zoom in" disabled={zoom >= 2.4} onClick={() => changeZoom(zoom + .2)}><ZoomIn aria-hidden="true" /></button>
            <button type="button" aria-label="Reset view" title="Reset view (Home)" onClick={reset}><RotateCcw aria-hidden="true" /></button>
          </div>
        </div>
      </div>
      <div class="tc-armory-picker" role="group" aria-label={subject === 'operator' ? 'Choose operator' : 'Choose weapon'}>
        <button type="button" class="tc-armory-step" aria-label="Previous model" onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></button>
        <div class="tc-armory-names">{names.map((name, i) => <button key={name} type="button" aria-pressed={i === selected} onClick={() => select(i)}>
          <small aria-hidden="true">{String(i + 1).padStart(2, '0')}</small><span>{name}</span>
        </button>)}</div>
        <button type="button" class="tc-armory-step" aria-label="Next model" onClick={() => step(1)}><ChevronRight aria-hidden="true" /></button>
      </div>
      <p id="tc-armory-instructions" class="tc-armory-tip"><Move aria-hidden="true" />Drag to rotate<span> · Scroll or pinch to zoom · Arrow keys to rotate</span></p>
    </footer>
  </section>
}
