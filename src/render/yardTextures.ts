import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace,
} from 'three/webgpu'
import type { Texture } from 'three/webgpu'
import { random } from './yardKit'
import type { Rect } from './yardKit'

type Ctx = CanvasRenderingContext2D
const latin = '"Bahnschrift","DIN Alternate","Roboto Condensed","Arial Narrow",sans-serif'
const kanji = '"Yu Gothic UI","Hiragino Sans","Noto Sans JP","Meiryo",sans-serif'

function surface(width: number, height = width) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Unable to create a yard texture')
  return { canvas, ctx }
}

function tiling(canvas: HTMLCanvasElement, color = true) {
  const texture = new CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.anisotropy = 8
  if (color) texture.colorSpace = SRGBColorSpace
  return texture
}

/** Tileable multi-octave value noise in 0..1. */
function noise(size: number, base: number, octaves: number, seed: number) {
  const next = random(seed)
  const out = new Float32Array(size * size)
  let amplitude = 0.5
  let total = 0
  for (let octave = 0, cells = base; octave < octaves; octave++, cells *= 2, amplitude *= 0.55) {
    const lattice = Float32Array.from({ length: cells * cells }, next)
    total += amplitude
    for (let y = 0; y < size; y++) {
      const gy = y / size * cells
      const iy = Math.floor(gy)
      const fy = (gy - iy) ** 2 * (3 - 2 * (gy - iy))
      const top = iy * cells
      const bottom = (iy + 1) % cells * cells
      for (let x = 0; x < size; x++) {
        const gx = x / size * cells
        const ix = Math.floor(gx)
        const fx = (gx - ix) ** 2 * (3 - 2 * (gx - ix))
        const right = (ix + 1) % cells
        const a = lattice[top + ix] + (lattice[top + right] - lattice[top + ix]) * fx
        const b = lattice[bottom + ix] + (lattice[bottom + right] - lattice[bottom + ix]) * fx
        out[y * size + x] += (a + (b - a) * fy) * amplitude
      }
    }
  }
  return out.map((v) => v / total)
}

function wrapped(size: number, x: number, y: number, radius: number, draw: (x: number, y: number) => void) {
  for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
    if (x + dx > -radius && x + dx < size + radius && y + dy > -radius && y + dy < size + radius) draw(x + dx, y + dy)
  }
}

/** Neutral concrete; both variants cover 4 m and take their hue from vertex colors. */
function concrete(slab: boolean, seed: number) {
  const size = 1024
  const { canvas, ctx } = surface(size)
  const bumps = surface(size)
  const next = random(seed)
  const cloud = noise(512, 4, 6, seed)
  const image = ctx.createImageData(size, size)
  const relief = bumps.ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (dx: number, dy: number) => cloud[(y + dy >> 1 & 511) * 512 + (x + dx >> 1 & 511)]
    const n = at(0, 0)
    const grain = next()
    const speck = slab && grain > 0.988 ? -24 : grain < 0.004 ? -20 : 0
    const value = 236 + (n - 0.5) * 34 + (grain - 0.5) * (slab ? 11 : 7) + speck
    const i = (y * size + x) * 4
    image.data[i] = value
    image.data[i + 1] = value - (0.5 - n) * 3
    image.data[i + 2] = value - (0.5 - n) * 9
    image.data[i + 3] = 255
    relief.data[i] = 128 + (at(-2, 0) - at(2, 0)) * 260 + (grain - 0.5) * 9
    relief.data[i + 1] = 128 - (at(0, -2) - at(0, 2)) * 260 + (grain - 0.5) * 9
    relief.data[i + 2] = 252
    relief.data[i + 3] = 255
  }
  ctx.putImageData(image, 0, 0)
  bumps.ctx.putImageData(relief, 0, 0)

  const groove = (x: number, y: number, length: number, vertical: boolean, w: number, strength: number) => {
    const [gw, gh] = vertical ? [w, length] : [length, w]
    ctx.fillStyle = 'rgba(74,70,66,' + strength + ')'
    ctx.fillRect(x - (vertical ? w / 2 : 0), y - (vertical ? 0 : w / 2), gw, gh)
    ctx.fillStyle = 'rgba(255,252,242,' + strength * 0.55 + ')'
    if (vertical) ctx.fillRect(x + w / 2, y, w * 0.6, length)
    else ctx.fillRect(x, y + w / 2, length, w * 0.6)
    const slopes = vertical ? ['rgb(70,128,215)', 'rgb(186,128,215)'] : ['rgb(128,186,215)', 'rgb(128,70,215)']
    slopes.forEach((color, i) => {
      bumps.ctx.fillStyle = color
      if (vertical) bumps.ctx.fillRect(x - w + i * w, y, w, length)
      else bumps.ctx.fillRect(x, y - w + i * w, length, w)
    })
  }
  if (slab) {
    // Broom finish, saw cuts at 2 m and a wider expansion joint every 4 m.
    ctx.globalAlpha = 0.05
    ctx.strokeStyle = '#4d4a45'
    for (let y = 0; y < size; y += 5) {
      ctx.lineWidth = 1 + next()
      ctx.beginPath()
      ctx.moveTo(0, y + next() * 2)
      ctx.lineTo(size, y + next() * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    for (const at of [2, size / 2]) {
      groove(at, 0, size, true, at === 2 ? 5 : 3, at === 2 ? 0.6 : 0.36)
      groove(0, at, size, false, at === 2 ? 5 : 3, at === 2 ? 0.6 : 0.36)
    }
    for (let i = 0; i < 5; i++) {
      let x = next() * size
      let y = next() * size
      let angle = next() * 6.28
      ctx.strokeStyle = 'rgba(82,76,70,0.32)'
      ctx.lineWidth = 1.3
      ctx.beginPath()
      ctx.moveTo(x, y)
      for (let k = 0; k < 14; k++) {
        angle += (next() - 0.5) * 1.1
        ctx.lineTo(x += Math.cos(angle) * 13, y += Math.sin(angle) * 13)
      }
      ctx.stroke()
    }
  } else {
    // Board-formed panels, 2 m by 1 m, with recessed tie holes.
    for (let row = 0; row < 4; row++) {
      groove(0, row * 256 + 2, size, false, 4, 0.34)
      for (let column = 0; column < 2; column++) groove(column * 512 + 2, row * 256, 256, true, 3, 0.26)
      for (let column = 0; column < 2; column++) {
        ctx.fillStyle = 'rgba(' + (next() > 0.5 ? '255,248,232' : '110,112,112') + ',' + (0.03 + next() * 0.05) + ')'
        ctx.fillRect(column * 512 + 4, row * 256 + 4, 508, 252)
        for (const dx of [64, 448]) {
          const x = column * 512 + dx
          const y = row * 256 + 128
          ctx.fillStyle = 'rgba(92,88,82,0.55)'
          ctx.beginPath()
          ctx.arc(x, y, 6, 0, 7)
          ctx.fill()
          ctx.fillStyle = 'rgba(255,250,238,0.5)'
          ctx.fillRect(x - 5, y + 6, 10, 2)
          const drip = ctx.createLinearGradient(0, y, 0, y + 90)
          drip.addColorStop(0, 'rgba(120,100,82,0.17)')
          drip.addColorStop(1, 'rgba(120,100,82,0)')
          ctx.fillStyle = drip
          ctx.fillRect(x - 4, y + 5, 8, 86)
        }
      }
    }
  }
  return { map: tiling(canvas), normal: tiling(bumps.canvas, false) }
}

/** Trapezoidal cladding: eight ribs across, one sheet lap down. */
function ribbed() {
  const size = 512
  const { canvas, ctx } = surface(size)
  const bumps = surface(size)
  const next = random(91)
  const pitch = size / 8
  for (let i = 0; i < 8; i++) {
    const x = i * pitch
    const bands: [number, number, string, string][] = [
      [0, 24, '#f4f4f2', '#8080ff'], [24, 10, '#cfd3d4', '#d880b8'], [34, 20, '#d9dcdc', '#8080ff'], [54, 10, '#fbfbfa', '#2880b8'],
    ]
    for (const [from, width, fill, slope] of bands) {
      ctx.fillStyle = fill
      ctx.fillRect(x + from, 0, width, size)
      bumps.ctx.fillStyle = slope
      bumps.ctx.fillRect(x + from, 0, width, size)
    }
    ctx.fillStyle = 'rgba(40,52,60,0.16)'
    ctx.fillRect(x + 33, 0, 3, size)
  }
  for (let i = 0; i < 70; i++) {
    const x = next() * size
    const y = next() * size
    const length = 40 + next() * 170
    const drip = ctx.createLinearGradient(0, y, 0, y + length)
    drip.addColorStop(0, 'rgba(96,74,58,' + (0.04 + next() * 0.09) + ')')
    drip.addColorStop(1, 'rgba(96,74,58,0)')
    ctx.fillStyle = drip
    wrapped(size, x, y, length, (px, py) => {
      ctx.save()
      ctx.translate(px - x, py - y)
      ctx.fillRect(x, y, 2 + (i % 5), length)
      ctx.restore()
    })
  }
  ctx.fillStyle = 'rgba(38,48,55,0.42)'
  ctx.fillRect(0, 0, size, 5)
  ctx.fillStyle = 'rgba(255,255,255,0.5)'
  ctx.fillRect(0, 5, size, 3)
  for (let i = 0; i < 8; i++) for (const y of [22, 268]) {
    ctx.fillStyle = 'rgba(58,66,70,0.62)'
    ctx.beginPath()
    ctx.arc(i * pitch + 12, y, 3, 0, 7)
    ctx.fill()
  }
  return { map: tiling(canvas), normal: tiling(bumps.canvas, false) }
}

const layout = {
  // Tintable paint and marks.
  paint: [128, 128], hazard: [512, 64], grad: [64, 64], glow: [128, 128], tyre: [128, 448], stain: [192, 192], drips: [416, 224],
  siteA: [448, 448], siteB: [448, 448], arrow: [128, 256], chevrons: [128, 256],
  mid: [448, 160], long: [448, 160], tunnel: [448, 160], berth: [704, 176], mural: [1024, 288], port: [560, 176],
  code: [320, 144], stencil: [256, 176], load: [256, 128],
  n1: [128, 160], n2: [128, 160], n3: [128, 160], n4: [128, 160], n5: [128, 160], n6: [128, 160], n7: [128, 160], letterA: [192, 224], letterB: [192, 224],
  // Opaque hardware faces.
  wayfind: [640, 416], gateA: [512, 112], gateB: [512, 112], arch: [512, 112], safety: [256, 176], overhead: [256, 176], voltage: [160, 208], restrict: [256, 176],
  shutter: [384, 352], door: [224, 320], louver: [256, 160], window: [384, 128], cabinet: [192, 288], container: [448, 448],
  crate: [320, 288], grate: [256, 64], manhole: [160, 160], tower: [512, 128], lamp: [64, 64],
} as const
export type Cell = keyof typeof layout
export type Atlas = Record<Cell, Rect>

function text(ctx: Ctx, value: string, x: number, y: number, size: number, width: number, font = latin, weight = 700) {
  ctx.font = weight + ' ' + size + 'px ' + font
  const scale = Math.min(1, width / ctx.measureText(value).width)
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(scale, 1)
  ctx.fillText(value, 0, 0)
  ctx.restore()
}

/** One opaque skin per hit state, shared by both sides of every firing shutter. */
export function breachSkin(damaged: boolean) {
  const { canvas, ctx } = surface(1152, 384)
  const next = random(853)
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  rect('#15232c', 0, 0, 1152, 384)
  for (let y = 10; y < 370; y += 61) {
    rect('#526876', 10, y, 1132, 56)
    rect('#80929a', 10, y, 1132, 5)
    rect('#374955', 10, y + 46, 1132, 10)
  }
  // Twin locking shoes with inward-pointing enamel slashes.
  for (const mirror of [false, true]) {
    ctx.save()
    if (mirror) { ctx.translate(1152, 0); ctx.scale(-1, 1) }
    rect('#192a34', 23, 0, 62, 384)
    rect('#809099', 28, 0, 50, 384)
    rect('#4e606c', 34, 0, 44, 384)
    for (const y of [29, 192, 355]) {
      ctx.fillStyle = '#23303a'
      ctx.beginPath()
      ctx.arc(54, y, 12, 0, Math.PI * 2)
      ctx.fill()
      rect('#b9c4c3', 46, y - 7, 16, 12)
    }
    for (const x of [107, 199]) {
      ctx.beginPath()
      ctx.moveTo(x, 68)
      ctx.lineTo(x + 69, 68)
      ctx.lineTo(x + 129, 192)
      ctx.lineTo(x + 69, 316)
      ctx.lineTo(x, 316)
      ctx.lineTo(x + 60, 192)
      ctx.closePath()
      ctx.strokeStyle = '#263743'
      ctx.lineWidth = 10
      ctx.stroke()
      ctx.fillStyle = damaged ? '#f4522b' : '#ff9332'
      ctx.fill()
    }
    ctx.restore()
  }
  // A folded, chamfered backing plate keeps the stencil legible across the corrugations.
  ctx.beginPath()
  for (const [x, y] of [[324, 48], [828, 48], [869, 89], [869, 295], [828, 336], [324, 336], [283, 295], [283, 89]]) {
    ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.lineWidth = 14
  ctx.strokeStyle = '#192831'
  ctx.stroke()
  ctx.fillStyle = '#263743'
  ctx.fill()
  ctx.lineWidth = 3
  ctx.strokeStyle = '#99a7ac'
  ctx.stroke()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#fff4d9'
  text(ctx, 'BREACH', 576, 154, 137, 496, latin, 900)
  for (let i = 0; i < 2500; i++) {
    rect(i % 2 ? '#fff4df24' : '#181e2750', next() * 1152, next() * 384, 1 + next() ** 5 * 8, 1 + next() * 2)
  }
  for (const x of [381, 595]) {
    rect('#111b22', x - 9, 236, 194, 61)
    rect('#435057', x, 245, 176, 43)
    if (damaged && x === 595) continue
    ctx.shadowColor = damaged ? '#ff4614' : '#ff9b16'
    ctx.shadowBlur = 23
    rect(damaged ? '#ff5527' : '#ffae20', x, 245, 176, 43)
    rect(damaged ? '#ffba6f' : '#ffe891', x + 4, 249, 168, 32)
    ctx.shadowBlur = 0
  }
  if (damaged) {
    // Chipped edges expose pale aggregate over the dark core. No alpha holes.
    for (const [x, y] of [[252, 212], [919, 136]]) {
      for (let i = 0; i < 10; i++) {
        const angle = i * Math.PI / 5 + next() * 0.4
        const length = 77 + next() * 146
        ctx.beginPath()
        ctx.moveTo(x, y)
        for (let j = 1; j <= 6; j++) {
          const r = j / 6 * length
          ctx.lineTo(x + r * Math.cos(angle) + next() * 25 - 12, y + r * Math.sin(angle) + next() * 23 - 11)
        }
        ctx.strokeStyle = '#e2d5b5'
        ctx.lineWidth = 6 + next() * 6
        ctx.stroke()
        ctx.strokeStyle = '#151c20'
        ctx.lineWidth -= 3
        ctx.stroke()
      }
      for (let i = 0; i < 110; i++) {
        const angle = next() * Math.PI * 2
        const r = next() ** 2 * 90
        const size = (1 - r / 100) * (4 + next() * 15)
        ctx.fillStyle = r < 26 ? '#192226' : i % 3 ? '#ecdcc2' : '#948676'
        ctx.beginPath()
        ctx.ellipse(x + Math.cos(angle) * r, y + Math.sin(angle) * r, size, size / 2, next() * Math.PI, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

function hardwareAtlas() {
  const size = 2048
  const { ctx } = surface(size)
  const rects = {} as Record<Cell, Rect>
  const boxes: [Cell, number, number, number, number][] = []
  const shelves: { x: number; y: number; h: number }[] = []
  let bottom = 6
  const cells = (Object.entries(layout) as [Cell, readonly [number, number]][]).sort((a, b) => b[1][1] - a[1][1])
  for (const [name, [w, h]] of cells) {
    // First-fit shelves: tall cells open a row, shorter ones fill its remainder.
    let shelf = shelves.find((s) => s.x + w + 8 <= size && h <= s.h)
    if (!shelf) {
      shelves.push(shelf = { x: 8, y: bottom, h })
      bottom += h + 12
    }
    const { x, y } = shelf
    boxes.push([name, x, y, w, h])
    rects[name] = [(x + 1) / size, (y + 1) / size, (x + w - 1) / size, (y + h - 1) / size]
    shelf.x += w + 16
  }
  if (bottom > size) throw new Error('Yard atlas overflow: ' + bottom)
  const next = random(407)
  const white = '#fff'

  const draw = (name: Cell, w: number, h: number) => {
    const fill = (color: string, a = 0, b = 0, c = w, d = h) => {
      ctx.fillStyle = color
      ctx.fillRect(a, b, c, d)
    }
    const wear = (amount: number, chip = 5) => {
      // Worn paint only loses coverage, so markings stay crisp and never add new hues.
      ctx.globalCompositeOperation = 'destination-out'
      for (let i = 0; i < w * h * amount / 100; i++) {
        ctx.fillStyle = 'rgba(0,0,0,' + (0.15 + next() * 0.5) + ')'
        const r = 0.5 + next() ** 7 * chip
        ctx.beginPath()
        ctx.ellipse(next() * w, next() * h, r * 1.7, r, next() * 3, 0, 7)
        ctx.fill()
      }
      ctx.globalCompositeOperation = 'source-over'
    }
    const label = (jp: string, en: string, color = white) => {
      ctx.fillStyle = color
      text(ctx, jp, w / 2, h * 0.32, h * 0.5, w * 0.9, kanji, 800)
      text(ctx, en, w / 2, h * 0.8, h * 0.29, w * 0.86)
    }
    const plate = (color: string, trim: string) => {
      fill(trim)
      fill(color, 6, 6, w - 12, h - 12)
      ctx.fillStyle = 'rgba(30,36,40,0.55)'
      for (const px of [15, w - 15]) for (const py of [15, h - 15]) {
        ctx.beginPath()
        ctx.arc(px, py, 3, 0, 7)
        ctx.fill()
      }
    }
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    const sideArrow = (cx: number, cy: number, r: number, turn: number) => {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(turn)
      ctx.beginPath()
      ctx.moveTo(0, -r)
      ctx.lineTo(r * 0.85, 0)
      ctx.lineTo(r * 0.34, 0)
      ctx.lineTo(r * 0.34, r)
      ctx.lineTo(-r * 0.34, r)
      ctx.lineTo(-r * 0.34, 0)
      ctx.lineTo(-r * 0.85, 0)
      ctx.fill()
      ctx.restore()
    }
    const gate = (color: string, left: string, right: string, badge: string) => {
      plate('#24333d', '#d9d4c6')
      fill(color, 12, 12, h - 24, h - 24)
      ctx.fillStyle = white
      text(ctx, badge, h / 2, h * 0.54, h * 0.68, h)
      ctx.textAlign = 'left'
      text(ctx, left, h + 10, h * 0.36, h * 0.38, w - h - 30, kanji, 800)
      text(ctx, right, h + 10, h * 0.74, h * 0.27, w - h - 30)
    }

    switch (name) {
      case 'paint': fill(white); wear(0.6, 1); break
      case 'hazard':
        fill(white)
        ctx.fillStyle = '#20262a'
        for (let i = -1; i < 9; i++) {
          ctx.beginPath()
          ctx.moveTo(i * 64, h)
          ctx.lineTo(i * 64 + 32, h)
          ctx.lineTo(i * 64 + 96, 0)
          ctx.lineTo(i * 64 + 64, 0)
          ctx.fill()
        }
        wear(0.5)
        break
      case 'grad': {
        const g = ctx.createLinearGradient(0, h, 0, 0)
        for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, 'rgba(255,255,255,' + (1 - i / 8) ** 2 + ')')
        fill(g as unknown as string)
        break
      }
      case 'glow': {
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2)
        for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, 'rgba(255,255,255,' + (1 - i / 8) ** 2 + ')')
        fill(g as unknown as string)
        break
      }
      case 'tyre':
        for (const cx of [w * 0.28, w * 0.72]) for (let i = 0; i < 56; i++) {
          const fade = Math.sin((i + 0.5) / 56 * Math.PI) ** 0.7
          fill('rgba(255,255,255,' + 0.55 * fade + ')', cx - 15, i * 8, 9, 6)
          fill('rgba(255,255,255,' + 0.55 * fade + ')', cx - 3, i * 8 + 3, 7, 6)
          fill('rgba(255,255,255,' + 0.55 * fade + ')', cx + 7, i * 8, 9, 6)
        }
        break
      case 'stain':
        for (let i = 0; i < 34; i++) {
          const r = 18 + next() * 46
          const angle = next() * 7
          const far = next() * (w / 2 - r - 4)
          const cx = w / 2 + Math.cos(angle) * far
          const cy = h / 2 + Math.sin(angle) * far
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
          g.addColorStop(0, 'rgba(255,255,255,0.2)')
          g.addColorStop(0.7, 'rgba(255,255,255,0.12)')
          g.addColorStop(1, 'rgba(255,255,255,0)')
          ctx.fillStyle = g
          ctx.fillRect(cx - r, cy - r, r * 2, r * 2)
        }
        break
      case 'drips':
        for (let i = 0; i < 90; i++) {
          const length = h * (0.15 + next() ** 2 * 0.8)
          const g = ctx.createLinearGradient(0, 0, 0, length)
          g.addColorStop(0, 'rgba(255,255,255,' + (0.12 + next() * 0.3) + ')')
          g.addColorStop(1, 'rgba(255,255,255,0)')
          ctx.fillStyle = g
          ctx.fillRect(next() * w, 0, 1.5 + next() * 9, length)
        }
        break
      case 'siteA': case 'siteB': {
        ctx.strokeStyle = ctx.fillStyle = white
        ctx.lineWidth = 16
        ctx.beginPath()
        ctx.arc(w / 2, h / 2, w / 2 - 14, 0, 7)
        ctx.stroke()
        ctx.lineWidth = 4
        ctx.beginPath()
        ctx.arc(w / 2, h / 2, w / 2 - 34, 0, 7)
        ctx.stroke()
        text(ctx, name === 'siteA' ? 'A' : 'B', w / 2, h * 0.46, 290, 300, latin, 800)
        text(ctx, name === 'siteA' ? '第一集積区' : '第二集積区', w / 2, h * 0.79, 40, 220, kanji, 800)
        ctx.globalCompositeOperation = 'destination-out'
        fill('#000', w / 2 - 4, 0, 8, h * 0.12)
        fill('#000', w / 2 - 4, h * 0.88, 8, h * 0.12)
        fill('#000', 0, h / 2 - 4, w * 0.12, 8)
        fill('#000', w * 0.88, h / 2 - 4, w * 0.12, 8)
        ctx.globalCompositeOperation = 'source-over'
        wear(0.5)
        break
      }
      case 'letterA': case 'letterB': case 'n1': case 'n2': case 'n3': case 'n4': case 'n5': case 'n6': case 'n7':
        ctx.fillStyle = white
        text(ctx, name.at(-1)!, w / 2, h * 0.54, h * 1.1, w, latin, 800)
        ctx.globalCompositeOperation = 'destination-out'
        fill('#000', w / 2 - 3, 0, 6, h * 0.3)
        fill('#000', w / 2 - 3, h * 0.72, 6, h * 0.3)
        ctx.globalCompositeOperation = 'source-over'
        wear(0.3)
        break
      case 'arrow': ctx.fillStyle = white; sideArrow(w / 2, h / 2, w * 0.56, 0); wear(0.5); break
      case 'chevrons':
        ctx.fillStyle = white
        for (let i = 0; i < 3; i++) {
          const top = 12 + i * 82
          ctx.beginPath()
          ctx.moveTo(w / 2, top)
          ctx.lineTo(w - 8, top + 46)
          ctx.lineTo(w - 8, top + 74)
          ctx.lineTo(w / 2, top + 28)
          ctx.lineTo(8, top + 74)
          ctx.lineTo(8, top + 46)
          ctx.fill()
        }
        wear(0.4)
        break
      case 'mid': label('中央通路', 'CENTER · MID'); wear(0.4); break
      case 'long': label('東搬出路', 'EAST LONG → A'); wear(0.4); break
      case 'tunnel': label('西連絡路', 'WEST TUNNEL → B'); wear(0.4); break
      case 'berth':
        ctx.fillStyle = white
        text(ctx, '07', w * 0.14, h * 0.54, h * 1.05, w * 0.26, latin, 800)
        ctx.textAlign = 'left'
        text(ctx, '第七岸壁', w * 0.29, h * 0.33, h * 0.5, w * 0.68, kanji, 800)
        text(ctx, 'BERTH SEVEN', w * 0.29, h * 0.78, h * 0.32, w * 0.68)
        wear(0.35)
        break
      case 'port': label('霧港物流埠頭', 'MIST PORT TERMINAL'); wear(0.25); break
      case 'mural': {
        // Port emblem: a peak and its reflection split by three bands of mist.
        ctx.fillStyle = ctx.strokeStyle = white
        ctx.beginPath()
        ctx.moveTo(18, 170)
        ctx.lineTo(104, 40)
        ctx.lineTo(128, 72)
        ctx.lineTo(152, 40)
        ctx.lineTo(238, 170)
        ctx.fill()
        ctx.globalCompositeOperation = 'destination-out'
        fill('#000', 0, 116, 180, 9)
        fill('#000', 74, 142, 200, 9)
        ctx.globalCompositeOperation = 'source-over'
        for (let i = 0; i < 3; i++) fill(white, 30 + i * 26, 186 + i * 24, 196 - i * 52, 12)
        ctx.textAlign = 'left'
        text(ctx, 'MIST YARD', 280, 112, 178, 720, latin, 800)
        text(ctx, '霧港第七埠頭　国際積替基地', 284, 234, 60, 710, kanji, 800)
        wear(0.2)
        break
      }
      case 'code':
        ctx.fillStyle = white
        ctx.textAlign = 'left'
        text(ctx, 'MYDU 407221', 8, 32, 56, w - 74)
        ctx.strokeStyle = white
        ctx.lineWidth = 4
        ctx.strokeRect(w - 54, 8, 44, 48)
        text(ctx, '5', w - 43, 33, 48, 40)
        text(ctx, '最大総重量  30,480 KG', 8, 84, 27, w - 16, kanji)
        text(ctx, 'TARE 2,230 KG   CU.M 33.2', 8, 120, 27, w - 16)
        break
      case 'stencil':
        ctx.strokeStyle = ctx.fillStyle = white
        ctx.lineWidth = 6
        for (const cx of [48, 104]) {
          sideArrow(cx, 58, 34, 0)
          fill(white, cx - 28, 100, 56, 7)
        }
        ctx.strokeRect(152, 24, 82, 82)
        ctx.beginPath()
        ctx.moveTo(172, 42)
        ctx.quadraticCurveTo(193, 88, 214, 42)
        ctx.closePath()
        ctx.fill()
        fill(white, 190, 66, 6, 26)
        fill(white, 176, 90, 34, 6)
        text(ctx, '天地無用  FRAGILE', w / 2, 146, 34, w - 16, kanji, 800)
        break
      case 'load': label('荷重 2.5t', 'MAX LOAD 2500 KG'); break
      case 'wayfind':
        plate('#2c4252', '#ded8c9')
        for (const [row, color, badge, jp, en, turn] of [
          [0, '#2f73b8', 'B', '第二集積区', 'WEST TUNNEL', -Math.PI / 2],
          [1, '#8b979c', '中', '中央通路', 'CENTER LANE', -Math.PI / 2],
          [2, '#e87430', 'A', '第一集積区', 'EAST LONG', Math.PI / 2],
        ] as const) {
          const top = 20 + row * 128
          fill('rgba(255,255,255,0.07)', 18, top, w - 36, 118)
          fill(color, 18, top, 118, 118)
          ctx.fillStyle = white
          ctx.textAlign = 'center'
          text(ctx, badge, 77, top + 63, row === 1 ? 74 : 104, 100, row === 1 ? kanji : latin, 800)
          ctx.textAlign = 'left'
          text(ctx, jp, 158, top + 42, 56, 330, kanji, 800)
          text(ctx, en, 160, top + 92, 34, 330)
          sideArrow(w - 78, top + 59, 40, turn)
        }
        break
      case 'gateA': gate('#e87430', '第一集積区　東門', 'STAGING A / EAST GATE', 'A'); break
      case 'gateB': gate('#2f73b8', '第二集積区　西門', 'STAGING B / WEST GATE', 'B'); break
      case 'arch':
        plate('#24333d', '#d9d4c6')
        ctx.fillStyle = white
        text(ctx, '高さ制限 4.0m   CLEARANCE', w / 2, h * 0.35, 40, w - 40, kanji, 800)
        fill('#f0b22c', 20, h * 0.62, w - 40, 22)
        break
      case 'safety':
        plate('#f5f2e8', '#3d7a62')
        fill('#3d7a62', 102, 20, 52, 18)
        fill('#3d7a62', 119, 3 + 6, 18, 42)
        ctx.fillStyle = '#2f6350'
        text(ctx, '安全第一', w / 2, 92, 58, w - 34, kanji, 800)
        text(ctx, 'SAFETY FIRST', w / 2, 144, 33, w - 40)
        break
      case 'overhead': case 'restrict':
        plate('#f0b22c', '#2b353c')
        ctx.fillStyle = '#20282d'
        ctx.beginPath()
        ctx.moveTo(w / 2, 16)
        ctx.lineTo(w / 2 + 42, 84)
        ctx.lineTo(w / 2 - 42, 84)
        ctx.fill()
        fill('#f0b22c', w / 2 - 4, 40, 8, 24)
        fill('#f0b22c', w / 2 - 4, 69, 8, 8)
        ctx.fillStyle = '#20282d'
        text(ctx, name === 'overhead' ? '頭上注意' : '立入禁止', w / 2, 114, 48, w - 34, kanji, 800)
        text(ctx, name === 'overhead' ? 'OVERHEAD LOAD' : 'AUTHORIZED ONLY', w / 2, 152, 26, w - 34)
        break
      case 'voltage':
        plate('#f0b22c', '#2b353c')
        ctx.fillStyle = '#20282d'
        ctx.beginPath()
        for (const [px, py] of [[92, 20], [50, 84], [76, 84], [62, 132], [112, 66], [84, 66]]) ctx.lineTo(px, py)
        ctx.fill()
        text(ctx, '高電圧', w / 2, 156, 38, w - 30, kanji, 800)
        text(ctx, '6600 V', w / 2, 188, 24, w - 30)
        break
      case 'shutter':
        fill('#d8dcda')
        for (let i = 0; i < 22; i++) {
          fill('#f1f3f0', 0, i * 15, w, 5)
          fill('#a9b1b2', 0, i * 15 + 11, w, 3)
        }
        fill('#6e7a80', 0, 0, 10, h)
        fill('#6e7a80', w - 10, 0, 10, h)
        fill('#59656b', 10, 326, w - 20, 26)
        fill('#e0e2dd', w / 2 - 34, 334, 68, 8)
        break
      case 'door':
        fill('#59676f')
        for (const px of [8, w / 2 + 2]) {
          fill('#e6e7e1', px, 8, w / 2 - 10, h - 12)
          fill('#c5cac7', px + 10, 176, w / 2 - 30, 116)
          fill('#eef0ea', px + 14, 180, w / 2 - 38, 108)
          fill('#3e5969', px + 24, 40, w / 2 - 58, 100)
          fill('#8fb0bf', px + 28, 44, 10, 92)
        }
        fill('#36434a', w / 2 - 18, 148, 9, 44)
        fill('#36434a', w / 2 + 10, 148, 9, 44)
        fill('#8d999f', 8, h - 20, w - 16, 16)
        break
      case 'louver':
        fill('#dfe2dd')
        fill('#5d6b72', 10, 10, w - 20, h - 20)
        for (let i = 0; i < 9; i++) {
          fill('#d3d8d5', 14, 14 + i * 15, w - 28, 8)
          fill('#33414a', 14, 22 + i * 15, w - 28, 5)
        }
        break
      case 'window': case 'tower': {
        fill('#e9e9e2')
        const panes = name === 'window' ? 4 : 6
        const pane = (w - 12) / panes
        for (let i = 0; i < panes; i++) {
          const g = ctx.createLinearGradient(0, 8, 0, h - 8)
          g.addColorStop(0, '#9cc4d3')
          g.addColorStop(0.5, '#4f7f96')
          g.addColorStop(1, '#2d4e60')
          ctx.fillStyle = g
          ctx.fillRect(8 + i * pane, 10, pane - 5, h - 20)
          ctx.fillStyle = 'rgba(255,255,255,0.2)'
          ctx.beginPath()
          ctx.moveTo(8 + i * pane + pane * 0.3, 10)
          ctx.lineTo(8 + i * pane + pane * 0.58, 10)
          ctx.lineTo(8 + i * pane + pane * 0.34, h - 10)
          ctx.lineTo(8 + i * pane + pane * 0.06, h - 10)
          ctx.fill()
        }
        break
      }
      case 'cabinet':
        fill('#aeb8b8')
        fill('#dfe2db', 6, 6, w - 12, h - 12)
        fill('#8b979b', w / 2 - 1, 8, 3, h - 16)
        for (const px of [20, w / 2 + 14]) for (let i = 0; i < 6; i++) fill('#73828a', px, 24 + i * 9, w / 2 - 34, 4)
        for (const px of [20, w / 2 + 14]) for (let i = 0; i < 6; i++) fill('#73828a', px, 224 + i * 9, w / 2 - 34, 4)
        fill('#33414a', w / 2 - 14, 128, 8, 40)
        fill('#33414a', w / 2 + 8, 128, 8, 40)
        fill('#4f7f96', 26, 96, 34, 24)
        break
      case 'container':
        // Freight doors: two leaves, four locking bars and cam keepers.
        fill('#c9cdca')
        for (const px of [14, w / 2 + 3]) {
          fill('#f2f2ee', px, 14, w / 2 - 17, h - 28)
          for (let i = 0; i < 5; i++) {
            fill('#d5d9d6', px + 10, 28 + i * 82, w / 2 - 37, 62)
            fill('#eceeea', px + 14, 33 + i * 82, w / 2 - 45, 54)
          }
        }
        fill('#4c585e', w / 2 - 3, 14, 6, h - 28)
        for (const px of [58, 158, w - 164, w - 64]) {
          fill('#7c898f', px, 6, 9, h - 12)
          fill('#fafaf6', px, 6, 3, h - 12)
          for (const py of [18, 128, 304, 408]) fill('#5a676d', px - 7, py, 23, 12)
          fill('#5a676d', px - 2, 226, 46, 9)
        }
        break
      case 'crate':
        fill('#ccd1cf')
        fill('#eff0eb', 10, 10, w - 20, h - 20)
        fill('#d9dcd9', 28, 78, w - 56, h - 108)
        fill('#e9ebe6', 34, 84, w - 68, h - 120)
        fill('#707c82', 8, 56, w - 16, 5)
        for (const px of [64, w - 96]) {
          fill('#59666d', px, 42, 32, 34)
          fill('#a8b2b3', px + 5, 47, 22, 12)
        }
        for (const px of [38, w - 80]) {
          fill('#7b878c', px, 176, 42, 24)
          fill('#3a474e', px + 5, 181, 32, 14)
        }
        break
      case 'grate':
        fill('#9ba19f')
        fill('#4b5558', 0, 7, w, h - 14)
        for (let i = 0; i < 32; i++) fill('#aab1af', i * 8, 9, 4, h - 18)
        fill('#8a9291', 0, h / 2 - 2, w, 4)
        break
      case 'manhole':
        ctx.fillStyle = '#7e8786'
        ctx.beginPath()
        ctx.arc(w / 2, h / 2, w / 2 - 2, 0, 7)
        ctx.fill()
        ctx.fillStyle = '#979f9c'
        ctx.beginPath()
        ctx.arc(w / 2, h / 2, w / 2 - 9, 0, 7)
        ctx.fill()
        ctx.save()
        ctx.clip()
        for (let i = 0; i < 12; i++) for (let k = 0; k < 12; k++) fill('#838c8a', i * 14 + (k & 1) * 7, k * 14, 8, 5)
        ctx.restore()
        fill('#979f9c', 48, 58, 64, 44)
        ctx.fillStyle = '#6d7776'
        text(ctx, '霧港', w / 2, h / 2 + 1, 30, 60, kanji, 800)
        break
      case 'lamp': {
        fill('#4a565e')
        fill('#fffbea', 6, 6, w - 12, h - 12)
        for (let i = 1; i < 4; i++) fill('#d9d6c4', i * 16 - 1, 6, 2, h - 12)
      }
    }
  }
  for (const [name, bx, by, w, h] of boxes) {
    ctx.save()
    ctx.translate(bx, by)
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    ctx.clip()
    draw(name, w, h)
    ctx.restore()
  }
  // Transparent texels are made white so mip levels never pull dark halos into the paint.
  const data = ctx.getImageData(0, 0, size, size).data
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] < 8) data[i] = data[i + 1] = data[i + 2] = 255
  const texture = new DataTexture(new Uint8Array(data.buffer), size, size)
  texture.colorSpace = SRGBColorSpace
  texture.generateMipmaps = true
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = 8
  texture.needsUpdate = true
  return { atlas: rects, texture }
}

export const skyFrom = -4
export const skySpan = 66

/** Half a panorama, repeated twice around the horizon. */
function sky() {
  const width = 2048
  const height = 1024
  const { canvas, ctx } = surface(width, height)
  const row = (degrees: number) => height * (1 - (degrees - skyFrom) / skySpan)
  const base = ctx.createLinearGradient(0, height, 0, 0)
  for (const [degrees, color] of [[-4, '#e8eeea'], [4, '#e2ecec'], [12, '#bfdde8'], [26, '#86bfdf'], [44, '#5aa0d0'], [62, '#3f86bf']] as const) {
    base.addColorStop((degrees - skyFrom) / skySpan, color)
  }
  ctx.fillStyle = base
  ctx.fillRect(0, 0, width, height)
  const next = random(2027)
  const puff = (color: string) => {
    const sprite = surface(128)
    const g = sprite.ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
    g.addColorStop(0, color + 'ff')
    g.addColorStop(0.62, color + 'f2')
    g.addColorStop(0.84, color + '80')
    g.addColorStop(1, color + '00')
    sprite.ctx.fillStyle = g
    sprite.ctx.fillRect(0, 0, 128, 128)
    return sprite.canvas
  }
  const [shade, body, light] = ['#a9c3d6', '#dbe7ee', '#fffdf6'].map(puff)
  const stamp = (sprite: HTMLCanvasElement, x: number, y: number, r: number, flat = 0.82) => {
    for (const dx of [-width, 0, width]) if (x + dx > -r && x + dx < width + r) ctx.drawImage(sprite, x + dx - r, y - r * flat, r * 2, r * 2 * flat)
  }
  // Each bank is one cumulus heap: broad flat base, tallest off centre, lit from the upper left.
  const bank = (x: number, degrees: number, w: number, h: number, alpha: number) => {
    const y = row(degrees)
    const peak = 0.34 + next() * 0.3
    const parts = Array.from({ length: Math.round(w / 9) }, () => {
      const t = next()
      const envelope = Math.max(0, t < peak ? t / peak : (1 - t) / (1 - peak)) ** 0.7
      const lift = next() * envelope
      return { x: x + (t - 0.5) * w, y: y - lift * h, r: (0.16 + 0.2 * envelope * (1 - lift * 0.5)) * h * (0.7 + next() * 0.6) + 6 }
    }).sort((a, b) => a.y - b.y)
    ctx.globalAlpha = alpha
    for (const p of parts) stamp(shade, p.x + p.r * 0.14, p.y + p.r * 0.2, p.r)
    for (const p of parts) stamp(body, p.x - p.r * 0.04, p.y - p.r * 0.06, p.r * 0.88)
    for (const p of parts) stamp(light, p.x - p.r * 0.17, p.y - p.r * 0.24, p.r * 0.62)
    ctx.globalAlpha = 1
  }
  // High, wind-drawn cirrus.
  for (let i = 0; i < 7; i++) {
    const [x, y, w] = [i * 300 + next() * 160, row(34 + next() * 20), 200 + next() * 260]
    ctx.globalAlpha = 0.09
    for (let k = 0; k < 46; k++) {
      const t = next() - 0.5
      stamp(light, x + t * w, y - t * 34 + (next() - 0.5) * 26 * (1 - Math.abs(t)), 26 + next() * 58 * (1 - Math.abs(t)), 0.12 + next() * 0.1)
    }
    ctx.globalAlpha = 1
  }
  for (const [x, degrees, w, h] of [[520, 11, 540, 185], [930, 9, 420, 120], [1340, 12, 640, 225], [1760, 8, 300, 105]] as const) bank(x, degrees, w, h, 1)
  for (let i = 0; i < 9; i++) bank(i * 235 + next() * 90, 5 + next() * 3, 260 + next() * 160, 42 + next() * 26, 0.85)
  const haze = ctx.createLinearGradient(0, row(17), 0, row(1))
  haze.addColorStop(0, 'rgba(232,240,238,0)')
  haze.addColorStop(1, 'rgba(232,240,238,0.95)')
  ctx.fillStyle = haze
  ctx.fillRect(0, row(17), width, height)
  const texture = new CanvasTexture(canvas)
  texture.wrapS = RepeatWrapping
  texture.colorSpace = SRGBColorSpace
  return texture
}

export interface YardTextures {
  floor: { map: Texture; normal: Texture }
  wall: { map: Texture; normal: Texture }
  ribs: { map: Texture; normal: Texture }
  atlas: Atlas
  marks: Texture
  sky: Texture
}

export function yardTextures(): YardTextures {
  const { atlas, texture } = hardwareAtlas()
  return { floor: concrete(true, 11), wall: concrete(false, 29), ribs: ribbed(), atlas, marks: texture, sky: sky() }
}
