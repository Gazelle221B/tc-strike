import { encodeInput } from '../game/input'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { LocalSim, params } from '../game/sim'
import { eventKey } from './eventMarks'
import type { EventMark } from './eventMarks'
import type { RoomMetrics } from './metrics'
import { openLocalMist } from './mistLocal'
import type { LocalMist, LocalMistOptions } from './mistLocal'
import { Pilot } from './mistPilot'
import { initialRoom, Room } from './room'
import type { OpenOptions, RoomInfo } from './room'
import type { Member } from './protocol'

export interface PeerOptions extends LocalMistOptions {
  name: string
  code: string
}

const seed = 0x4d495354
const tickMs = 1000 / params.tickRate
const kinds = layout.eventKind
const maxMarks = 2048
const wallNow = () => performance.timeOrigin + performance.now()

/** A complete game peer without rendering: its own WASM simulation, Room and mistlib node. */
export class MistPeer {
  info: RoomInfo = initialRoom
  /** Newest events since this peer took its current role, for comparing host and client inside one browser. */
  marks: EventMark[] = []
  /** When this client got its first snapshot, on the same clock as `marks`. */
  syncedAt?: number
  error?: string
  private readonly mist: LocalMist
  private readonly room: Room
  private readonly worker: Worker
  private readonly packet = new Uint8Array(4 + layout.input.size)
  private readonly cmd = this.packet.subarray(4)
  private pilot: Pilot
  private client = false
  private synced = true
  private slot = 0
  private seq = 0
  private time = performance.now()
  private accumulated = 0
  private boughtRound = 0

  static async create(options: PeerOptions) { return new MistPeer(await LocalSim.create(seed), options) }

  private constructor(private readonly sim: LocalSim, private readonly options: PeerOptions) {
    this.packet.set([layout.types.input, layout.proto, 1, 0])
    this.pilot = this.newPilot()
    this.configureSolo()
    this.mist = openLocalMist(options)
    this.room = new Room({
      hash: sim.game.content_hash(), name: () => options.name, view: () => this.read(),
      possess: (slot, team, bot) => {
        if (!sim.game.set_slot(slot, team, bot ? 2 : 1, 1)) return false
        if (!bot) sim.game.set_online()
        return true
      },
      snapshot: (slot) => sim.game.snapshot(slot), checkpoint: () => sim.game.checkpoint(),
      operations: () => sim.game.operations(),
      input: (slot, bytes) => { sim.game.push_input(slot, bytes) },
      command: (slot, kind, arg) => { sim.game.command(slot, kind, arg) },
      applySnapshot: (bytes) => {
        const applied = sim.game.apply_snapshot(bytes)
        if (applied && !this.synced) {
          this.synced = true
          this.syncedAt = wallNow()
        }
        return applied
      },
      events: (bytes) => this.mark(bytes, false),
      becomeClient: (slot, value) => this.swap(slot, value, true),
      becomeHost: (slot, value, epoch, members, checkpoint) => this.becomeHost(slot, value, epoch, members, checkpoint),
      fallback: () => {
        this.swap(0, seed, false)
        this.configureSolo()
      },
    }, seed, (info) => { this.info = info }, this.mist.network, (error) => this.fail(error))
    // Workers keep their pace in hidden frames, where page timers slow down.
    this.worker = new Worker(new URL('../game/pulse.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = () => {
      try { this.pulse(performance.now()) } catch (error) { this.fail(error) }
    }
    this.worker.onerror = event => this.fail(new Error(event.message))
    this.worker.postMessage(true)
  }

  open(options: OpenOptions) { return this.room.open(this.options.code, options) }
  disconnect() { return this.room.disconnect() }
  metrics(): RoomMetrics { return this.room.metrics() }
  engineStats() { return this.mist.stats() }
  /** Undefined until a client has its first snapshot. */
  view(): GameView | undefined { return this.synced ? this.read() : undefined }

  async dispose() {
    this.worker.terminate()
    try { await this.room.disconnect() } finally {
      try { this.room.dispose() } finally { this.mist.close() }
    }
  }

  private fail(error: unknown) {
    this.error = error instanceof Error ? error.stack ?? error.message : String(error)
    this.worker?.terminate()
    console.error(error)
  }

  private read() { return this.sim.readView(this.slot, 1) }

  private newPilot() { return new Pilot(this.slot, (a, b) => this.sim.game.los(...a, ...b)) }

  private configureSolo() {
    this.sim.game.set_solo(true)
    for (let slot = 0; slot < 6; slot++) this.sim.game.set_slot(slot, Number(slot >= 3), slot ? 2 : 1, 1)
  }

  private swap(slot: number, value: number, client: boolean) {
    const game = this.sim.reset(value, client ? 1 : 0)
    this.client = client
    this.synced = !client
    this.syncedAt = undefined
    // Another role or host starts over: its events are not comparable, and its ticks may repeat.
    this.marks = []
    this.slot = slot
    this.seq = this.accumulated = this.boughtRound = 0
    this.time = performance.now()
    this.pilot = this.newPilot()
    return game
  }

  private becomeHost(slot: number, value: number, epoch: number, members: Member[], checkpoint?: Uint8Array) {
    const game = this.swap(slot, value, false)
    if (checkpoint && !game.resume(checkpoint)) return false
    game.set_epoch(epoch & 0xff)
    game.set_online()
    return members.every((member) => game.set_slot(member.slot, member.team, member.bot ? 2 : 1, 1))
  }

  private mark(records: Uint8Array, sent: boolean) {
    const at = wallNow()
    const { hostId = '', epoch = 0 } = this.info
    const { size, kind } = layout.event
    for (let i = 0; i < records.length; i += size)
      this.marks.push({ key: eventKey(records.subarray(i, i + size)), kind: records[i + kind], at, hostId, epoch, sent })
    if (this.marks.length > maxMarks) this.marks.splice(0, this.marks.length - maxMarks)
  }

  private pulse(now: number) {
    this.room.update(now)
    if (!this.synced || !this.room.active) {
      this.time = now
      this.accumulated = 0
      return
    }
    this.accumulated = Math.min(this.accumulated + Math.max(0, now - this.time), tickMs * 4)
    this.time = now
    const { sim } = this
    while (this.accumulated >= tickMs) {
      this.accumulated -= tickMs
      const view = this.read()
      if (view.header.phase === layout.phase.buy && this.boughtRound !== view.header.roundNo) {
        this.boughtRound = view.header.roundNo
        for (const kind of [3, 2]) if (!this.client || !this.room.sendCommand(kind, 0)) sim.game.command(this.slot, kind, 0)
      }
      this.seq = (this.seq + 1) >>> 0
      encodeInput({ seq: this.seq, ...this.pilot.next(view), weaponSel: layout.weaponSelection.none, viewTick: sim.game.view_tick() }, this.cmd)
      if (this.client) {
        this.room.sendInput(sim.game.local_input(this.cmd), this.seq, now)
        sim.game.tick()
        continue
      }
      sim.game.push_input(this.slot, this.packet)
      sim.game.tick()
      const records = sim.game.take_events()
      const { size, kind, arg } = layout.event
      let buyStart = false
      for (let at = 0; at < records.length; at += size)
        buyStart ||= records[at + kind] === kinds.phaseChange && records[at + arg] === layout.phase.buy
      if (records.length) this.mark(records, true)
      this.room.hostStep(sim.game.view_tick(), records, buyStart, now)
    }
  }
}
