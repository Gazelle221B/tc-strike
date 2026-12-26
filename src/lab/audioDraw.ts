import { mapData } from '../game/sim'
import type { Shot } from './audioEngine'
import { HOP, PROBE, RATE } from './audioEngine'
import type { Picture } from './audioPicture'
import { OCCLUDED_HZ } from './audioSpatial'
import type { Placement, Spot } from './audioSpatial'
import { CEIL_DB, decodeDb, FLOOR_DB, freqToUnit, loudest, LogRows, palette, ROWS, toDb, unitToFreq } from './audioSpectrum'
import type { Track } from './audioTracks'

const ink = '#0a131d'
const paper = '#f4f3ec'
const dim = '#b3bec6'
const seafoam = '#56f2d2'
const vermilion = '#ff5837'
const rule = 'rgba(244,243,236,.13)'
const techFont = '"Bahnschrift SemiCondensed","Bahnschrift","DIN Alternate","Roboto Condensed",sans-serif'
const liveRamp = palette('live')
const css = (level: number) => {
  const c = liveRamp[level]
  return `rgb(${c & 255},${c >> 8 & 255},${c >> 16 & 255})`
}
export const signed = (n: number, digits = 0) => n.toFixed(digits)
export const clock = (s: number, digits = 1) => Math.floor(s / 60) + ':' + (s % 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0')
export const pitch = (hz: number) => hz < 1000 ? Math.round(hz) + ' Hz' : (hz / 1000).toFixed(hz < 9950 ? 1 : 0) + ' kHz'

interface Surface { pen: CanvasRenderingContext2D; w: number; h: number; em: number; small: number }

/** Matches the backing store to the element. Returns undefined while it is hidden. */
export function surface(canvas: HTMLCanvasElement): Surface | undefined {
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  if (!w || !h) return
  const ratio = Math.min(2, devicePixelRatio || 1)
  const width = Math.round(w * ratio)
  const height = Math.round(h * ratio)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const pen = canvas.getContext('2d')!
  const em = parseFloat(getComputedStyle(canvas).fontSize)
  pen.setTransform(ratio, 0, 0, ratio, 0, 0)
  pen.clearRect(0, 0, w, h)
  pen.textBaseline = 'middle'
  return { pen, w, h, em, small: Math.max(11, em * 0.78) }
}

const type = (pen: CanvasRenderingContext2D, size: number, weight = 600) => { pen.font = weight + ' ' + size + 'px ' + techFont }

export const SPAN = 12
export function timeWindow(duration: number, position: number, follow: boolean): [start: number, length: number] {
  if (!follow || duration <= SPAN) return [0, duration]
  return [Math.max(0, Math.min(duration - SPAN, position - SPAN * 0.62)), SPAN]
}

/** Plot rectangle inside the scope canvas, shared with pointer handling. */
export function scopeBox(w: number, h: number, em: number) {
  const x = em * 3.6
  const y = em * 1.9
  const meter = Math.max(em * 5, Math.min(em * 10, w * 0.15))
  return { x, y, w: Math.max(1, w - x - meter - em * 2.1), h: Math.max(1, h - y - em * 2), meter }
}

export interface Scope {
  picture?: Picture
  track: Track
  position: number
  follow: boolean
  pointer?: { x: number; y: number }
  meter: Float32Array
  peaks: Float32Array
}

const decades = [50, 100, 200, 500, 1000, 2000, 5000, 10_000]

export function drawScope(canvas: HTMLCanvasElement, state: Scope) {
  const area = surface(canvas)
  if (!area) return
  const { pen, w, h, em, small } = area
  const box = scopeBox(w, h, em)
  const { picture, position, track } = state
  const meterX = box.x + box.w + em * 0.9
  pen.fillStyle = '#08101a'
  pen.fillRect(box.x, box.y, box.w, box.h)

  if (picture) {
    const [start, length] = timeWindow(picture.duration, position, state.follow)
    const toX = (time: number) => box.x + (time - start) / length * box.w
    pen.save()
    pen.beginPath()
    pen.rect(box.x, box.y, box.w, box.h)
    pen.clip()
    pen.imageSmoothingEnabled = true
    // The first column is centred on time zero, hence the half-column shift.
    const from = start * picture.cps + 0.5
    for (const layer of [picture.file, picture.live]) {
      pen.drawImage(layer.canvas, from, 0, length * picture.cps, ROWS, box.x, box.y, box.w, box.h)
    }
    pen.restore()

    type(pen, small)
    pen.fillStyle = dim
    pen.textAlign = 'center'
    const steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20]
    const step = steps.find(s => s / length * box.w > em * 4.2) ?? 20
    for (let i = Math.ceil(start / step - 1e-6); i * step <= start + length + 1e-6; i++) {
      const x = toX(i * step)
      pen.fillRect(x, box.y + box.h, 1, em * 0.35)
      pen.fillText(step < 1 ? (i * step).toFixed(step < 0.1 ? 2 : 1) + ' s' : clock(i * step, 0),
        Math.max(box.x + em, Math.min(box.x + box.w - em, x)), box.y + box.h + em * 1.15)
    }

    pen.textAlign = 'left'
    track.calls?.forEach((call, i, all) => {
      const end = all[i + 1]?.at ?? picture.duration
      const x = toX(call.at)
      const right = Math.min(box.x + box.w, toX(end))
      if (right <= box.x || x >= box.x + box.w) return
      const active = position >= call.at && position < end
      const left = Math.max(box.x, x)
      pen.fillStyle = active ? paper : 'rgba(244,243,236,.3)'
      if (x >= box.x) pen.fillRect(x, box.y - em * 1.4, 1, em * 1.4)
      if (active) pen.fillRect(left, box.y - 2, right - left, 2)
      pen.fillStyle = active ? paper : dim
      if (pen.measureText(call.label).width < right - left - em * 0.5) pen.fillText(call.label, left + em * 0.4, box.y - em * 0.8)
    })
    if (!track.calls) {
      pen.fillStyle = dim
      pen.fillText('Frequency over time', box.x, box.y - em * 0.8)
    }
  }

  // Frequency axis, shared by the picture and the meter.
  type(pen, small)
  pen.textAlign = 'right'
  for (const hz of decades) {
    const y = box.y + (1 - freqToUnit(hz)) * box.h
    pen.fillStyle = rule
    pen.fillRect(box.x, y, box.w, 1)
    pen.fillRect(meterX, y, box.meter, 1)
    pen.fillStyle = dim
    pen.fillText(hz < 1000 ? String(hz) : hz / 1000 + 'k', box.x - em * 0.55, y)
  }
  pen.fillText('Hz', box.x - em * 0.55, box.y - em * 0.8)

  // Meter: the same rows as the picture, for the window that just played.
  const bars = Math.min(96, Math.floor(box.h / 3))
  const pitchY = box.h / bars
  for (let i = 0; i < bars; i++) {
    const a = Math.floor(i / bars * ROWS)
    const b = Math.max(a + 1, Math.floor((i + 1) / bars * ROWS))
    let level = 0
    let hold = 0
    for (let row = a; row < b; row++) {
      level = Math.max(level, state.meter[row])
      hold = Math.max(hold, state.peaks[row])
    }
    const y = box.y + i * pitchY
    const thick = Math.max(1, pitchY - 1)
    if (level > 1) {
      pen.fillStyle = css(Math.round(Math.max(120, level)))
      pen.fillRect(meterX, y, level / 255 * box.meter, thick)
    }
    if (hold > 1) {
      pen.fillStyle = paper
      pen.fillRect(meterX + hold / 255 * box.meter, y, 1.5, thick)
    }
  }
  pen.fillStyle = 'rgba(244,243,236,.4)'
  pen.fillRect(meterX - 1, box.y, 1, box.h)
  pen.fillStyle = dim
  pen.textAlign = 'center'
  for (const db of [-80, -40]) {
    const x = meterX + (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB) * box.meter
    pen.fillStyle = rule
    pen.fillRect(x, box.y, 1, box.h)
    pen.fillStyle = dim
    pen.fillText(signed(db) + (db === -40 ? ' dBFS' : ''), x, box.y + box.h + em * 1.15)
  }
  pen.textAlign = 'left'
  const top = loudest(state.meter)
  pen.fillStyle = top ? paper : dim
  pen.fillText(top ? 'Peak ' + pitch(top.hz) : 'Level', meterX, box.y - em * 0.8)

  if (!picture) return
  const [start, length] = timeWindow(picture.duration, position, state.follow)
  const x = box.x + (position - start) / length * box.w
  pen.fillStyle = vermilion
  pen.fillRect(x - 1, box.y - em * 0.35, 2, box.h + em * 0.7)
  pen.beginPath()
  pen.moveTo(x - em * 0.42, box.y - em * 0.45)
  pen.lineTo(x + em * 0.42, box.y - em * 0.45)
  pen.lineTo(x, box.y + em * 0.15)
  pen.fill()

  const at = state.pointer
  if (!at || at.x < box.x || at.x > box.x + box.w || at.y < box.y || at.y > box.y + box.h) return
  const time = start + (at.x - box.x) / box.w * length
  const unit = 1 - (at.y - box.y) / box.h
  const column = Math.min(picture.columns - 1, Math.round(time * picture.cps))
  const cell = column * ROWS + Math.min(ROWS - 1, Math.floor((1 - unit) * ROWS))
  const heard = picture.heard[column]
  const level = (heard ? picture.live : picture.file).data[cell]
  pen.fillStyle = 'rgba(244,243,236,.55)'
  pen.fillRect(box.x, at.y, box.w, 1)
  pen.fillRect(at.x, box.y, 1, box.h)
  type(pen, small, 700)
  const text = pitch(unitToFreq(unit)) + '   ' + clock(time) + '   ' + (level ? signed(decodeDb(level)) : 'under ' + signed(FLOOR_DB)) +
    ' dBFS   ' + (heard ? 'measured' : column < picture.drafted ? 'from file' : 'loading')
  const width = pen.measureText(text).width + em * 1.2
  const tx = at.x + em + width > box.x + box.w ? at.x - em - width : at.x + em
  const ty = Math.max(box.y + em, at.y - em * 1.5)
  pen.fillStyle = ink
  pen.fillRect(tx, ty - em * 0.95, width, em * 1.9)
  pen.fillStyle = heard ? seafoam : dim
  pen.fillRect(tx, ty - em * 0.95, 2, em * 1.9)
  pen.fillStyle = paper
  pen.textAlign = 'left'
  pen.fillText(text, tx + em * 0.65, ty)
}

export function drawOverview(canvas: HTMLCanvasElement, picture: Picture | undefined, position: number, follow: boolean) {
  const area = surface(canvas)
  if (!area) return
  const { pen, w, h, em } = area
  pen.fillStyle = '#08101a'
  pen.fillRect(0, 0, w, h)
  if (!picture) return
  for (const layer of [picture.file, picture.live]) pen.drawImage(layer.canvas, 0, 0, w, h)
  const [start, length] = timeWindow(picture.duration, position, follow)
  if (length < picture.duration) {
    const a = start / picture.duration * w
    const b = (start + length) / picture.duration * w
    pen.fillStyle = 'rgba(10,19,29,.5)'
    pen.fillRect(0, 0, a, h)
    pen.fillRect(b, 0, w - b, h)
    pen.strokeStyle = 'rgba(244,243,236,.75)'
    pen.strokeRect(a + 0.5, 0.5, b - a - 1, h - 1)
  }
  pen.fillStyle = vermilion
  pen.fillRect(Math.max(0, Math.min(w - 2, position / picture.duration * w - 1)), 0, 2, h)
  pen.fillRect(Math.max(0, Math.min(w - em * 0.5, position / picture.duration * w - em * 0.25)), 0, em * 0.5, em * 0.2)
}

/** Stage shown around the playable bounds, in metres. */
const [west, east, north, south] = mapData.bounds
export const yard = { x: west - 1, z: north - 1, w: east - west + 2, h: south - north + 2 }
const CELL = 0.5

/** Tints every place the listener hears without a wall in between, using the match line-of-sight test. */
export function clearMap(clear: (x: number, z: number) => boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil((east - west) / CELL)
  canvas.height = Math.ceil((south - north) / CELL)
  const pen = canvas.getContext('2d')!
  const image = pen.createImageData(canvas.width, canvas.height)
  for (let i = 0, z = 0; z < canvas.height; z++) for (let x = 0; x < canvas.width; x++, i += 4) {
    image.data.set(clear(west + (x + 0.5) * CELL, north + (z + 0.5) * CELL) ? [86, 242, 210, 66] : [0, 0, 0, 0], i)
  }
  pen.putImageData(image, 0, 0)
  return canvas
}

/** Slower than sound so the eye can follow it. The game itself plays shots without travel time. */
export const WAVE_SPEED = 42

export interface Yard {
  zone?: HTMLCanvasElement
  listener: Spot
  source: Spot
  yaw: number
  radius: number
  placement: Placement
  shot?: Shot
  /** Where the last shot was fired. The marker may have moved since. */
  origin?: { spot: Spot; radius: number }
  now: number
  still: boolean
}

export function drawYard(canvas: HTMLCanvasElement, state: Yard) {
  const area = surface(canvas)
  if (!area) return
  const { pen, w, h, em } = area
  const { listener, source, placement, shot, radius, origin } = state
  const scale = w / yard.w
  const px = em / scale
  pen.save()
  pen.scale(scale, h / yard.h)
  pen.translate(-yard.x, -yard.z)
  pen.fillStyle = '#0d1925'
  pen.fillRect(west, north, east - west, south - north)
  if (state.zone) pen.drawImage(state.zone, west, north, east - west, south - north)

  const tone = placement.audible ? placement.clear ? seafoam : vermilion : dim
  pen.save()
  pen.beginPath()
  pen.rect(west, north, east - west, south - north)
  pen.clip()
  if (shot && origin && !state.still) {
    const elapsed = state.now - shot.began
    pen.lineWidth = HOP / RATE * WAVE_SPEED * 1.15
    pen.strokeStyle = shot.at.clear ? paper : '#ff9a80'
    shot.envelope.forEach((level, i) => {
      const r = (elapsed - i * HOP / RATE) * WAVE_SPEED
      if (r <= 0 || r > origin.radius) return
      const alpha = Math.min(1, level * 7) * (1 - r / origin.radius)
      if (alpha < 0.01) return
      pen.globalAlpha = alpha
      pen.beginPath()
      pen.arc(origin.spot.x, origin.spot.z, r, 0, 2 * Math.PI)
      pen.stroke()
    })
    pen.globalAlpha = 1
  }
  pen.strokeStyle = 'rgba(244,243,236,.42)'
  pen.lineWidth = 1 / scale
  pen.setLineDash([0.6, 0.6])
  pen.beginPath()
  pen.arc(source.x, source.z, radius, 0, 2 * Math.PI)
  pen.stroke()
  pen.setLineDash([])
  pen.restore()

  for (const { min, max } of mapData.solids) {
    const tall = max[1] >= 2
    const x = Math.max(yard.x, min[0])
    const z = Math.max(yard.z, min[2])
    const right = Math.min(yard.x + yard.w, max[0])
    const bottom = Math.min(yard.z + yard.h, max[2])
    if (right <= x || bottom <= z) continue
    pen.fillStyle = tall ? '#2b4254' : '#1a2c3a'
    pen.fillRect(x, z, right - x, bottom - z)
    pen.strokeStyle = tall ? '#5d7a8d' : '#40586a'
    pen.lineWidth = 1 / scale
    pen.strokeRect(x, z, right - x, bottom - z)
  }

  pen.strokeStyle = tone
  pen.lineWidth = 2 / scale
  if (!placement.clear || !placement.audible) pen.setLineDash([0.7, 0.55])
  pen.beginPath()
  pen.moveTo(source.x, source.z)
  pen.lineTo(listener.x, listener.z)
  pen.stroke()
  pen.setLineDash([])

  // The player: facing wedge and one arc per ear, lit by the measured channel level.
  pen.translate(listener.x, listener.z)
  pen.rotate(-state.yaw)
  const view = pen.createRadialGradient(0, 0, 0, 0, 0, px * 4.4)
  view.addColorStop(0, 'rgba(244,243,236,.42)')
  view.addColorStop(1, 'rgba(244,243,236,0)')
  pen.fillStyle = view
  pen.beginPath()
  pen.moveTo(0, 0)
  pen.arc(0, 0, px * 4.4, -Math.PI / 2 - 0.62, -Math.PI / 2 + 0.62)
  pen.fill()
  const live = shot && !shot.done
  ;[live ? shot.left : 0, live ? shot.right : 0].forEach((level, side) => {
    const lit = Math.max(0, Math.min(1, (toDb(level * level) + 66) / 46))
    const middle = side ? 0 : Math.PI
    pen.lineCap = 'round'
    for (const [color, alpha, width] of [[paper, 0.28, 0.14], [seafoam, lit, 0.2 + lit * 0.35]] as const) {
      pen.strokeStyle = color
      pen.globalAlpha = alpha
      pen.lineWidth = px * width
      pen.beginPath()
      pen.arc(0, 0, px * 1.75, middle - 0.75, middle + 0.75)
      pen.stroke()
    }
    pen.globalAlpha = 1
  })
  pen.restore()
}

const points = 110
const plotRows = new LogRows(points, PROBE, RATE)
const DEPTH = 54

/** Energy spectrum of the last shot at the source and at the ear. 0 dB is the loudest source band. */
export function drawPlot(canvas: HTMLCanvasElement, shot?: Shot) {
  const area = surface(canvas)
  if (!area) return
  const { pen, w, h, em, small } = area
  const box = { x: em * 2.7, y: em * 0.6, w: w - em * 3.1, h: h - em * 2.1 }
  const toX = (hz: number) => box.x + freqToUnit(hz) * box.w
  const toY = (db: number) => box.y + Math.min(1, Math.max(0, -db / DEPTH)) * box.h
  type(pen, small)
  pen.textAlign = 'right'
  for (const db of [0, -24, -48]) {
    pen.fillStyle = rule
    pen.fillRect(box.x, toY(db), box.w, 1)
    pen.fillStyle = dim
    pen.fillText(signed(db), box.x - em * 0.45, toY(db))
  }
  pen.textAlign = 'center'
  for (const hz of [100, 1000, 10_000]) {
    pen.fillStyle = rule
    pen.fillRect(toX(hz), box.y, 1, box.h)
    pen.fillStyle = dim
    pen.fillText(pitch(hz).replace('.0', ''), toX(hz), box.y + box.h + em * 0.85)
  }
  if (!shot || !shot.dryEnergy) {
    pen.fillText('Fire a shot to measure it', box.x + box.w / 2, toY(-12))
    return
  }
  const { clear } = shot.at
  const value = (power: Float64Array, i: number) => plotRows.peak(power, i)
  let top = 1e-12
  for (let i = 0; i < points; i++) top = Math.max(top, value(shot.dry, i))
  const trace = (power: Float64Array) => {
    pen.beginPath()
    for (let i = 0; i < points; i++) {
      pen.lineTo(box.x + (1 - (i + 0.5) / points) * box.w, toY(toDb(value(power, i) / top)))
    }
  }
  const color = clear ? seafoam : vermilion
  trace(shot.ear)
  pen.lineTo(box.x, box.y + box.h)
  pen.lineTo(box.x + box.w, box.y + box.h)
  pen.globalAlpha = 0.2
  pen.fillStyle = color
  pen.fill()
  pen.globalAlpha = 1
  pen.lineJoin = 'round'
  pen.lineWidth = 1.5
  pen.strokeStyle = paper
  trace(shot.dry)
  pen.stroke()
  pen.lineWidth = 2
  pen.strokeStyle = color
  trace(shot.ear)
  pen.stroke()
  if (clear) return
  pen.setLineDash([3, 3])
  pen.lineWidth = 1
  pen.beginPath()
  pen.moveTo(toX(OCCLUDED_HZ), box.y)
  pen.lineTo(toX(OCCLUDED_HZ), box.y + box.h)
  pen.stroke()
  pen.setLineDash([])
}
