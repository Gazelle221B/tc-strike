import paramsJson from '../../crates/cs-core/params/default.json?raw'
import mapJson from '../../crates/cs-core/maps/de_mist.json?raw'
import { decodeView } from './layout'
import type { Vec3 } from './layout'
import init, { Game, PlaybackMap } from './pkg/cs_core.js'

export interface MapData {
  displayName: string
  bounds: [number, number, number, number]
  solids: { id: string; min: Vec3; max: Vec3 }[]
  shutters?: { id: string; min: Vec3; max: Vec3 }[]
  sites: { id: string; bounds: [number, number, number, number] }[]
}

interface ParamsData {
  tickRate: number
  move: { height: number; crouchHeight: number; crouchTicks: number; walkMult: number; eye: number; crouchEye: number }
  combat: { switchSec: number; headRadius: number; headOffset: number; bodyRadius: number; bodyTopOffset: number }
  view: { kickScale: number }
  economy: { armorPrice: number }
  round: { firstBuySec: number; buySec: number; sideSwapAfter: number; winsRequired: number; liveSec: number }
  bomb: { bombSec: number; plantSec: number; defuseSec: number }
  noise: { footstepRadius: number; landRadius: number; reloadRadius: number; interactRadius: number }
  weapons: {
    name: string; price: number; noiseRadius: number; moveSpeed: number; fireIntervalTicks: number
    automatic: boolean; magazine: number; reloadSec: number; scope?: { fovDeg: number } | null
  }[]
}

export const mapData: MapData = JSON.parse(mapJson)
export const params: ParamsData = JSON.parse(paramsJson)

export const createPlaybackMap = () => new PlaybackMap(mapJson)

export class LocalSim {
  private cachedView?: DataView

  static async create(seed: number) {
    const { memory } = await init()
    const host = new Game(paramsJson, mapJson, seed, 0)
    host.set_operations(true)
    return new LocalSim(host, memory)
  }

  private constructor(public game: Game, private readonly memory: WebAssembly.Memory) {}

  reset(seed: number, role: 0 | 1) {
    const game = new Game(paramsJson, mapJson, seed, role)
    if (!role) game.set_operations(true)
    this.game.free()
    this.game = game
    this.cachedView = undefined
    return game
  }

  readView(slot: number, alpha: number) {
    this.game.view(slot, alpha)
    const buffer = this.memory.buffer
    const ptr = this.game.view_ptr()
    const len = this.game.view_len()
    if (this.cachedView?.buffer !== buffer || this.cachedView.byteOffset !== ptr ||
        this.cachedView.byteLength !== len) {
      this.cachedView = new DataView(buffer, ptr, len)
    }
    return decodeView(this.cachedView)
  }
}
