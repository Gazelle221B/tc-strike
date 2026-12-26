export const layout = {
  proto: 1, maxSlots: 10, maxSnapshotLen: 256, maxViewLen: 276,
  types: { input: 1, snapshot: 2, events: 3, command: 4, checkpoint: 5 },
  input: { size: 16, seq: 0, buttons: 4, yaw: 6, pitch: 8, weaponSel: 10, reserved: 11, viewTick: 12 },
  header: { size: 32, type: 0, proto: 1, flags: 2, count: 3, tick: 4, ackSeq: 8,
    phase: 12, roundNo: 13, scoreAtk: 14, scoreDef: 15, phaseTicksLeft: 16, bombState: 18,
    bombSlot: 19, bombPosCm: 20, plantProgress: 26, defuseProgress: 27, winner: 28, reason: 29,
    localSlot: 30, epoch: 31 },
  player: { size: 18, slot: 0, flags: 1, posCm: 2, yaw: 8, pitch: 10, hp: 12,
    weaponId: 13, shotSeq: 14, kills: 15, deaths: 16, reserved: 17 },
  local: { size: 44, pos: 0, vel: 12, spray: 24, money: 28, armor: 30, crouchTicks: 31,
    primaryId: 32, magPrimary: 33, reservePrimary: 34, magPistol: 35, reservePistol: 36,
    fireCd: 37, reloadLeft: 38, switchLeft: 39, shotCounter: 40, prevButtons: 42 },
  view: { size: 20, recoilPitch: 0, recoilYaw: 4, spreadRad: 8, eyeHeight: 12,
    noiseLevel: 16, interact: 17, spectateSlot: 18, reserved: 19 },
  event: { size: 12, kind: 0, slotA: 1, slotB: 2, arg: 3, posCm: 4, tickLo: 10 },
  phase: { buy: 0, live: 1, bombPlanted: 2, roundEnd: 3, matchEnd: 4 },
  bombState: { carried: 0, dropped: 1, planted: 2, defused: 3, exploded: 4 },
  team: { atk: 0, def: 1 }, winner: { none: 0, atk: 1, def: 2 },
  reason: { elimination: 1, time: 2, explosion: 3, defuse: 4 },
  snapshotFlags: { view: 1, fastForward: 2, shutterMask: 60 },
  playerFlags: { alive: 1, def: 2, crouched: 4, grounded: 8, reloading: 16,
    scoped: 32, bot: 64, carrier: 128 },
  buttons: { forward: 1, back: 2, left: 4, right: 8, jump: 16, crouch: 32, walk: 64,
    fire: 128, scope: 256, reload: 512, use: 1024, scan: 2048, veil: 4096, anchor: 8192 },
  weaponSelection: { none: 0, primary: 1, pistol: 2, blade: 3 },
  interact: { none: 0, plant: 1, defuse: 2, pickup: 3 },
  eventKind: { shot: 1, kill: 4, footstep: 5, land: 6, reloadStart: 7, dryFire: 8,
    plantStart: 10, planted: 12, defuseStart: 13, defused: 14, exploded: 15, bombBeep: 16,
    bombDropped: 17, bombPicked: 18, phaseChange: 20, roundEnd: 21,
    scan: 22, veil: 23, anchor: 24, reveal: 25, disarm: 26, hitBody: 64,
    hitHead: 65, purchase: 66, buyDenied: 67 },
  none: 255,
} as const

/** Two bits each in the snapshot header: sealed, damaged, open. */
export const shutterState = (flags: number, index: number) => (flags >>> (2 + 2 * index)) & 3
export const validShutters = (flags: number) => shutterState(flags, 0) < 3 && shutterState(flags, 1) < 3

/** Local views include a rendering trailer. Network snapshots contain only the physical shutter states. */
export function validSnapshotFlags(flags: number, phase: number, view: boolean) {
  const f = layout.snapshotFlags
  const allowed = f.shutterMask | (view ? f.view | f.fastForward : 0)
  return !(flags & ~allowed) && !!(flags & f.view) === view && validShutters(flags) &&
    (phase !== layout.phase.buy || !(flags & f.shutterMask))
}

export type Vec3 = [number, number, number]

function cm(dv: DataView, offset: number): Vec3 {
  return [dv.getInt16(offset, true) / 100, dv.getInt16(offset + 2, true) / 100,
    dv.getInt16(offset + 4, true) / 100]
}

function vector(dv: DataView, offset: number): Vec3 {
  return [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true),
    dv.getFloat32(offset + 8, true)]
}

export function decodeView(dv: DataView) {
  const { header: h, player: p, local: l, view: v } = layout
  if (dv.byteLength < h.size) throw new Error('Truncated WASM view header')
  const count = dv.getUint8(h.count)
  const local = h.size + count * p.size
  const view = local + l.size
  if (dv.getUint8(h.type) !== layout.types.snapshot || dv.getUint8(h.proto) !== layout.proto ||
      !validSnapshotFlags(dv.getUint8(h.flags), dv.getUint8(h.phase), true) || count > layout.maxSlots ||
      dv.byteLength !== view + v.size) throw new Error('Invalid WASM view')
  return {
    header: {
      flags: dv.getUint8(h.flags), tick: dv.getUint32(h.tick, true), ackSeq: dv.getUint32(h.ackSeq, true),
      phase: dv.getUint8(h.phase), roundNo: dv.getUint8(h.roundNo), scoreAtk: dv.getUint8(h.scoreAtk),
      scoreDef: dv.getUint8(h.scoreDef), phaseTicksLeft: dv.getUint16(h.phaseTicksLeft, true),
      bombState: dv.getUint8(h.bombState), bombSlot: dv.getUint8(h.bombSlot), bombPosition: cm(dv, h.bombPosCm),
      plantProgress: dv.getUint8(h.plantProgress), defuseProgress: dv.getUint8(h.defuseProgress),
      winner: dv.getUint8(h.winner), reason: dv.getUint8(h.reason), localSlot: dv.getUint8(h.localSlot),
      epoch: dv.getUint8(h.epoch),
    },
    players: Array.from({ length: count }, (_, i) => {
      const at = h.size + i * p.size
      return {
        slot: dv.getUint8(at + p.slot), flags: dv.getUint8(at + p.flags), position: cm(dv, at + p.posCm),
        yaw: dv.getUint16(at + p.yaw, true), pitch: dv.getInt16(at + p.pitch, true),
        hp: dv.getUint8(at + p.hp), weaponId: dv.getUint8(at + p.weaponId),
        shotSeq: dv.getUint8(at + p.shotSeq), kills: dv.getUint8(at + p.kills), deaths: dv.getUint8(at + p.deaths),
      }
    }),
    local: {
      position: vector(dv, local + l.pos), velocity: vector(dv, local + l.vel),
      spray: dv.getFloat32(local + l.spray, true), money: dv.getUint16(local + l.money, true),
      armor: dv.getUint8(local + l.armor), crouchTicks: dv.getUint8(local + l.crouchTicks),
      primaryId: dv.getUint8(local + l.primaryId), magPrimary: dv.getUint8(local + l.magPrimary),
      reservePrimary: dv.getUint8(local + l.reservePrimary), magPistol: dv.getUint8(local + l.magPistol),
      reservePistol: dv.getUint8(local + l.reservePistol), fireCd: dv.getUint8(local + l.fireCd),
      reloadLeft: dv.getUint8(local + l.reloadLeft), switchLeft: dv.getUint8(local + l.switchLeft),
      shotCounter: dv.getUint16(local + l.shotCounter, true), prevButtons: dv.getUint16(local + l.prevButtons, true),
    },
    view: {
      recoilPitch: dv.getFloat32(view + v.recoilPitch, true), recoilYaw: dv.getFloat32(view + v.recoilYaw, true),
      spreadRad: dv.getFloat32(view + v.spreadRad, true), eyeHeight: dv.getFloat32(view + v.eyeHeight, true),
      noiseLevel: dv.getUint8(view + v.noiseLevel), interact: dv.getUint8(view + v.interact),
      spectateSlot: dv.getUint8(view + v.spectateSlot),
    },
  }
}

export function decodeEvents(bytes: Uint8Array) {
  const e = layout.event
  if (bytes.byteLength % e.size) throw new Error('Truncated WASM events')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: bytes.byteLength / e.size }, (_, i) => {
    const at = i * e.size
    return {
      kind: dv.getUint8(at + e.kind), slotA: dv.getUint8(at + e.slotA), slotB: dv.getUint8(at + e.slotB),
      arg: dv.getUint8(at + e.arg), position: cm(dv, at + e.posCm), tickLo: dv.getUint16(at + e.tickLo, true),
    }
  })
}

export type GameView = ReturnType<typeof decodeView>
export type GameEvent = ReturnType<typeof decodeEvents>[number] & { source?: Vec3 }

/** A shot endpoint is the impact. Keep the audible origin with the event before recording it. */
export function isShot({ kind }: GameEvent) {
  const k = layout.eventKind
  return kind === k.shot || kind === k.hitHead || kind === k.hitBody
}

export function locateShots(view: GameView, events: GameEvent[]) {
  for (const e of events) {
    if (!isShot(e)) continue
    const actor = view.players.find(p => p.slot === e.slotA)
    if (actor) e.source = actor.position
  }
}
