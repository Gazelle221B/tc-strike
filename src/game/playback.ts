import { Sfx } from '../audio/sfx'
import type { GameRenderer } from '../render/renderer'
import { Eliminations } from './highlights'
import { decodeAngles } from './input'
import { layout } from './layout'
import type { Vec3 } from './layout'
import { operation } from './operations'
import { sampleReel } from './reel'
import type { Reel } from './reel'
import type { Settings } from './settings'
import { createPlaybackMap, params } from './sim'

export interface PlaybackFrame { reel: Reel; ms: number; previousMs: number; slot: number }

const empty = new Float32Array()

/** The playback camera reads an immutable recording. No commands are sent to the live room. */
export class Playback {
  private reel?: Reel
  private lastSlot = -1
  private readonly map = createPlaybackMap()
  private readonly los = (from: Vec3, to: Vec3) => this.map.los(...from, ...to)
  private readonly streak = new Eliminations()
  private audio: Sfx

  constructor(private readonly graphics: GameRenderer, settings: Settings) {
    this.audio = new Sfx(settings, this.los, false)
    void this.audio.resume()
  }

  draw({ reel, ms, previousMs, slot }: PlaybackFrame) {
    const seeking = this.reel !== reel || previousMs < 0 || previousMs >= ms || this.lastSlot !== slot
    const { view, events } = sampleReel(reel, ms, seeking ? -1 : previousMs)
    const player = view.players.find(p => p.slot === slot)
    if (seeking || !player) {
      this.graphics.resetScene()
      this.audio.reset()
      this.streak.clear()
      this.reel = player ? reel : undefined
      this.lastSlot = slot
    }
    if (!player || !this.map.set_shutters(view.header.flags)) return
    if (slot !== view.header.localSlot) {
      view.view.recoilPitch = view.view.recoilYaw = 0
      view.local.reloadLeft = view.local.switchLeft = 0
      view.local.velocity = [0, 0, 0]
      // The recording only has private ammo for the original player. A different
      // POV must not lock open or rack its weapon using that player's empty magazine.
      view.local.magPistol = view.local.magPrimary = -1
      view.local.shotCounter = player.shotSeq
    }
    view.header.localSlot = slot
    view.view.spectateSlot = layout.none
    view.view.eyeHeight = player.flags & layout.playerFlags.crouched ? params.move.crouchEye : params.move.eye
    const aim = { ...decodeAngles(player.yaw, player.pitch), swayX: 0, swayY: 0 }
    // Rebuild fields on the first draw after a cut without replaying one-shot effects or sound.
    const visible = seeking ? events.filter(e => operation(e.kind)) : events
    this.graphics.draw(view, aim, visible, [], ms, this.los, empty)
    if (seeking) return
    const [x, y, z] = player.position
    this.audio.frame(view, events, [x, y + view.view.eyeHeight, z], aim.yaw, this.streak.update(view, events))
  }

  dispose() {
    this.audio.dispose()
    this.map.free()
    this.graphics.resetScene()
  }
}
