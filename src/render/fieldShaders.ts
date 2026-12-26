import { BackSide, Color, DoubleSide, FrontSide, MeshBasicNodeMaterial, Vector3, Vector4 } from 'three/webgpu'
import type { Node, NodeFrame, Side } from 'three/webgpu'
import {
  Break, Discard, Fn, If, Loop, atan, cameraFar, cameraNear, cameraPosition, color, cos, dFdy, dot, exp, float, length,
  max, min, mix, modelPosition, modelScale, positionView, positionWorld, screenCoordinate, sin, smoothstep, uniform, vec2, vec3, vec4,
  viewZToPerspectiveDepth,
} from 'three/tsl'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

/** Per-mesh shader inputs. shape = radius (m), progress, march steps, opacity (veil: noise seed). */
export interface FieldData { origin: Vector3; shape: Vector4; tint: Color }

/** `time` wraps here, so every shader rate below is a multiple of 0.1 rad/s and stays seamless. */
export const timePeriod = Math.PI * 20

export function createFieldMaterials() {
  const data = (frame: NodeFrame) => frame.object!.userData as FieldData
  const time = uniform(0)
  const origin = uniform(new Vector3()).onObjectUpdate((frame) => data(frame).origin)
  const shape = uniform(new Vector4()).onObjectUpdate((frame) => data(frame).shape)
  const tint = uniform(new Color()).onObjectUpdate((frame) => data(frame).tint)
  const radius = shape.x
  const progress = shape.y
  const steps = shape.z
  const opacity = shape.w

  // ---- Veil: opaque displaced sphere. Its hull is the exact gameplay sphere; displacement only goes inwards. ----

  const gyroid = (p: Vec3) => dot(sin(p), cos(p.yzx))
  const cloud = (p: Vec3) => {
    const seeded = p.add(opacity)
    const broad = gyroid(seeded.mul(3.3).add(vec3(time.mul(0.3), time.mul(-0.2), time.mul(0.1)))).toVar()
    const swirl = gyroid(seeded.zxy.mul(7.3).add(vec3(broad.mul(0.9).add(time.mul(-0.4)), time.mul(0.3), broad))).toVar()
    const fine = gyroid(seeded.yzx.mul(16.1).add(vec3(swirl.mul(0.8), time.mul(0.5), swirl.add(broad))))
    // Absolute values crease in the valleys and stay round outside, which reads as billowing smoke.
    return broad.abs().mul(0.42).add(swirl.abs().mul(0.36)).add(fine.abs().mul(0.17)).clamp(0, 1)
  }
  const veilDistance = (p: Vec3) => length(p).sub(cloud(p).mul(0.24).add(0.79))

  const ray = () => {
    const direction = positionWorld.sub(cameraPosition).normalize().toVar()
    const eye = cameraPosition.sub(origin).div(radius).toVar()
    const along = dot(eye, direction).toVar()
    return { direction, eye, along, chord: along.mul(along).sub(dot(eye, eye)).add(1).toVar() }
  }
  // GLSL requires ascending smoothstep edges, including for masks that fade out.
  const rimColor = (surface: Vec3) => {
    const side = smoothstep(-0.25, 0.4, dot(surface, vec3(-0.45, -0.7, 0.55)))
    // The last eighth of the duration turns the whole rim warm: a dissolve warning that never opens a sight line.
    return mix(tint, color('#ff8a3c'), max(side, smoothstep(0.86, 0.94, progress)))
  }

  const veilOutside = (raymarch: boolean) => Fn(() => {
    const { direction, eye, along, chord } = ray()
    const half = chord.max(0).sqrt().toVar()
    const entry = along.negate().sub(half).toVar()
    const surface = eye.add(direction.mul(entry)).toVar()
    const lit = vec3().toVar()
    const sky = surface.y.mul(0.5).add(0.5)
    if (raymarch) {
      // Interleaved gradient noise hides the step contours on grazing rays.
      const grain = dot(screenCoordinate, vec2(0.06711056, 0.00583715)).fract().mul(52.9829189).fract()
      const t = entry.add(grain.mul(0.026)).toVar()
      const end = entry.add(half.mul(2)).toVar()
      const cover = float(0).toVar()
      Loop(16, ({ i }) => {
        If(float(i).greaterThanEqual(steps).or(t.greaterThan(end)).or(cover.greaterThan(0.96)), () => { Break() })
        const p = eye.add(direction.mul(t)).toVar()
        const d = veilDistance(p).toVar()
        // Trace the empty shell by distance, then composite the soft crust of the cloud front to back.
        If(d.lessThan(0.05), () => {
          const key = veilDistance(p.add(vec3(-0.06, 0.105, 0.052))).sub(d).mul(5).add(0.25).clamp(0, 1)
          const depth = smoothstep(0.82, 0.99, length(p))
          const shade = mix(color('#5d6a76'), color('#f4f5f0'), key.mul(0.55).add(p.y.mul(0.16)).add(depth.mul(0.32)).clamp(0, 1))
            .add(tint.mul(depth.oneMinus().mul(0.1)))
          const layer = smoothstep(-0.05, 0.05, d).oneMinus().mul(0.62).mul(cover.oneMinus()).toVar()
          lit.addAssign(shade.mul(layer))
          cover.addAssign(layer)
        })
        t.addAssign(max(d.mul(0.8), 0.028))
      })
      const mist = mix(color('#75838e'), color('#ccd5d6'), sky)
      lit.addAssign(mist.mul(cover.oneMinus()))
    } else {
      lit.assign(mix(color('#7f8b95'), color('#dfe5e5'), sky))
    }
    const contour = smoothstep(0.2, 0.42, half).oneMinus()
    const outline = smoothstep(0.09, 0.2, half).oneMinus()
    const rim = rimColor(surface)
    return vec4(mix(mix(lit, rim, contour.mul(0.8)), rim.mul(0.22), outline.mul(0.85)), 1)
  })()

  const veilInside = (raymarch: boolean) => Fn(() => {
    const { direction, eye, along, chord } = ray()
    const exit = chord.max(0).sqrt().sub(along).toVar()
    // The camera shell also covers the near-plane band just outside the hull, where some rays miss the veil.
    Discard(chord.lessThan(0).or(exit.lessThan(0)))
    const base = mix(color('#75828d'), color('#ccd5d6'), direction.y.mul(0.5).add(0.5)).toVar()
    if (raymarch) {
      const glow = float(0).toVar()
      Loop(3, ({ i }) => {
        glow.addAssign(cloud(eye.add(direction.mul(min(exit, float(i).mul(0.27).add(0.16))))).mul(0.333))
      })
      base.mulAssign(glow.mul(0.75).add(0.55))
      base.addAssign(rimColor(direction).mul(glow.oneMinus().mul(0.12)))
    }
    return vec4(base, 1)
  })()

  const opaque = (node: Node<'vec4'>, side: Side) => {
    const material = new MeshBasicNodeMaterial({ side })
    material.colorNode = node
    return material
  }

  // ---- Holograms: sphere-traced line work inside the mesh box, in metres relative to the field position. ----

  /** Repeats space around Y and returns the point in the sector centred on +X. */
  const sector = (p: Vec3, count: number) => {
    const slice = Math.PI * 2 / count
    const angle = atan(p.z, p.x)
    const local = angle.sub(angle.div(slice).round().mul(slice))
    const flat = length(p.xz)
    return vec3(cos(local).mul(flat), p.y, sin(local).mul(flat))
  }
  const ring = (p: Vec3, size: Float, y: Float | number) => length(vec2(length(p.xz).sub(size), p.y.sub(y)))
  const box = (p: Vec3, half: Vec3) => {
    const q = p.abs().sub(half)
    return length(max(q, 0)).add(min(max(q.x, max(q.y, q.z)), 0))
  }
  const turn = (p: Vec2, angle: Float) => {
    const c = cos(angle).toVar()
    const s = sin(angle).toVar()
    return vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c)))
  }

  /**
   * Keeps the strongest sample of the ray and writes its true depth, so walls hide exactly the part behind them.
   * Line width never drops below a pixel, which keeps distant traces stable without extra steps.
   */
  const hologram = (distance: (p: Vec3) => Float, width: number, halo: number, strength: (p: Vec3) => Float) => {
    const trace = Fn(() => {
      const direction = positionWorld.sub(cameraPosition).normalize().toVar()
      const eye = cameraPosition.sub(origin).toVar()
      const pixel = length(dFdy(direction)).toVar()
      const center = modelPosition.sub(cameraPosition)
      const inverse = direction.reciprocal()
      const a = center.sub(modelScale.mul(0.5)).mul(inverse).toVar()
      const b = center.add(modelScale.mul(0.5)).mul(inverse).toVar()
      const near = min(a, b).toVar()
      const far = max(a, b).toVar()
      const t = max(near.x, max(near.y, max(near.z, 0.02))).toVar()
      const end = min(far.x, min(far.y, far.z)).toVar()
      const best = vec2(0, t).toVar()
      Loop(32, ({ i }) => {
        If(float(i).greaterThanEqual(steps).or(t.greaterThan(end)), () => { Break() })
        const d = distance(eye.add(direction.mul(t))).toVar()
        const footprint = pixel.mul(t).toVar()
        const line = smoothstep(width * 0.5, footprint.mul(1.2).add(width), d).oneMinus()
        const light = max(line, exp(d.max(0).negate().div(footprint.add(halo))).mul(0.3)).toVar()
        If(light.greaterThan(best.x), () => { best.assign(vec2(light, t)) })
        If(light.greaterThan(0.97), () => { Break() })
        t.addAssign(max(d.mul(0.85), footprint.mul(0.7).add(0.003)))
      })
      return best
    })().toVar()
    const material = new MeshBasicNodeMaterial({ side: BackSide, transparent: true, depthWrite: false, fog: false })
    material.colorNode = Fn(() => {
      const p = cameraPosition.sub(origin).add(positionWorld.sub(cameraPosition).normalize().mul(trace.y))
      const alpha = trace.x.sub(0.03).mul(opacity).mul(strength(p)).toVar()
      Discard(alpha.lessThan(0.004))
      return vec4(mix(tint, vec3(1), smoothstep(0.55, 1, trace.x).mul(0.45)), alpha)
    })()
    const viewZ = positionView.z.mul(trace.y).div(length(positionWorld.sub(cameraPosition)))
    material.depthNode = viewZToPerspectiveDepth(min(viewZ, cameraNear.negate()), cameraNear, cameraFar)
    return material
  }

  const wave = max(radius.mul(progress), 0.03)

  const scan = hologram((p) => {
    const rib = sector(p, 12)
    const tick = sector(p, 72)
    const ribs = length(vec2(length(rib.xy).sub(wave), rib.z))
    const crown = min(ring(p, wave.mul(0.866), wave.mul(0.5)), ring(p, wave.mul(0.5), wave.mul(0.866)))
    const floor = min(ring(p, wave, 0.03), ring(p, wave.mul(0.94), 0.03))
    const ticks = box(tick.sub(vec3(wave.mul(0.97), 0.03, 0)), vec3(wave.mul(0.03), 0.003, 0.003))
    return min(min(ribs, crown), min(floor, ticks))
  }, 0.012, 0.035, (p) => mix(1, 0.34, smoothstep(0.04, 0.3, p.y)))

  // Position the shootable core at the exact 0.20 m centre of its Rust hit sphere.
  const emitter = hologram((p) => {
    const q = vec3(turn(p.xz, time.mul(0.8)), p.y.sub(0.2)).xzy.toVar()
    const core = q.abs().dot(vec3(1)).sub(0.155).mul(0.577)
    const sweep = ring(p, float(0.17), sin(time.mul(1.2)).mul(0.125).add(0.2))
    const leg = sector(p, 3)
    const legs = length(vec2(leg.x.sub(p.y.mul(-0.65).add(0.2)), leg.z)).mul(0.84).max(p.y.sub(0.16))
    return min(min(core, sweep.sub(0.004)), min(legs.sub(0.006), ring(p, float(0.23), 0.02)))
  }, 0.008, 0.035, () => float(1))

  const ripple = hologram((p) => {
    const gap = radius.mul(0.25)
    const flat = length(p.xz)
    // Crests travel one gap every 5.2 s: 12 whole gaps per clock period.
    const crest = flat.sub(gap.mul(time.mul(1.2 / (Math.PI * 2)))).div(gap)
    const local = crest.sub(crest.round()).mul(gap)
    const mark = sector(p, 48)
    const marks = box(mark.sub(vec3(radius.mul(0.985), 0.025, 0)), vec3(radius.mul(0.015), 0.002, 0.002))
    return min(min(length(vec2(local, p.y.sub(0.025))).max(flat.sub(radius)), marks), ring(p, radius, 0.025))
  }, 0.01, 0.03, (p) => {
    const flat = length(p.xz).div(radius)
    return smoothstep(0.02, 0.12, flat).mul(mix(0.85, 0.2, smoothstep(0.1, 0.8, flat)).add(smoothstep(0.95, 0.985, flat).mul(0.4)))
  })

  // Beats speed up with the fuse but stay a pure function of progress, so every client pulses together.
  const beat = progress.mul(progress.mul(42).add(24)).fract()
  const charge = hologram((p) => {
    const q = p.div(radius).sub(vec3(0, 1.05, 0)).toVar()
    const outer = vec3(turn(q.xz, time.mul(0.7)), q.y).xzy.toVar()
    const middle = vec3(outer.x, turn(outer.yz, time.mul(1.1).add(0.9))).toVar()
    const inner = vec3(turn(middle.xy, time.mul(1.6).add(0.6)), middle.z).toVar()
    const swell = beat.oneMinus().mul(beat.oneMinus()).mul(0.045)
    const gyro = min(length(vec2(length(outer.xy).sub(swell.add(0.66)), outer.z)),
      min(length(vec2(length(middle.xz).sub(0.54), middle.y)), length(vec2(length(inner.yz).sub(0.42), inner.x))))
    // 60 shards rise per clock period and their angles repeat every five, so the wrap is invisible.
    const column = q.y.div(0.21).sub(time.mul(60 / timePeriod)).toVar()
    const shard = vec3(turn(q.xz, column.round().mul(Math.PI * 0.4).add(time.mul(0.9))), column.sub(column.round()).mul(0.21)).xzy
    const taper = smoothstep(0.8, 1.3, q.y).oneMinus().mul(smoothstep(-0.98, -0.7, q.y))
    const shards = box(shard, vec3(taper.mul(0.05).add(0.003), 0.022, 0.012))
    const pulse = ring(q, beat.mul(0.8).add(0.15), -1.02)
    return min(gyro, min(shards.max(q.y.sub(1.28)), pulse)).mul(radius)
  }, 0.014, 0.05, (p) => {
    const floor = smoothstep(0.06, 0.16, p.y.div(radius)).oneMinus()
    return mix(beat.oneMinus().mul(0.35).add(0.65), beat.oneMinus(), floor)
  })

  const echo = hologram((p) => {
    const angle = atan(p.z, p.x)
    const voice = sin(angle.mul(17).add(progress.mul(9))).mul(sin(angle.mul(5).sub(progress.mul(5)))).mul(radius)
    const front = ring(p, wave.add(voice.mul(0.018)), voice.abs().mul(0.03).add(0.02))
    return min(front, min(ring(p, wave.mul(0.76).add(voice.mul(0.009)), 0.02), ring(p, wave.mul(0.52), 0.02))).mul(0.8)
  }, 0.008, 0.022, (p) => mix(0.35, 1, smoothstep(0.55, 1, length(p.xz).div(wave))))

  // ---- Conventional meshes for the disabled, reduced-motion and over-budget cases. ----

  const flat = new MeshBasicNodeMaterial({ side: DoubleSide, transparent: true, depthWrite: false, fog: false })
  flat.forceSinglePass = true
  flat.colorNode = vec4(tint, opacity)

  return {
    time,
    march: { veil: opaque(veilOutside(true), FrontSide), inside: opaque(veilInside(true), BackSide), scan, emitter, ripple, charge, echo },
    plain: { veil: opaque(veilOutside(false), FrontSide), inside: opaque(veilInside(false), BackSide), flat },
  }
}
