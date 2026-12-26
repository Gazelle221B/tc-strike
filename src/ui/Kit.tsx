import { CloudFog, Radar, ScanLine } from 'lucide-preact'
import { tools } from '../game/operations'
import { keyLabel } from '../game/settings'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import type { Settings } from '../game/settings'
import type { GameRenderer } from '../render/renderer'
import './kit.css'

const Icons = { scan: Radar, veil: CloudFog, anchor: ScanLine }
export function Kit({ graphics, view, settings }: { graphics: GameRenderer; view: GameView; settings: Settings }) {
  const intel = graphics.intel
  const live = view.header.phase === layout.phase.live || view.header.phase === layout.phase.bombPlanted
  if (!intel || view.view.spectateSlot !== layout.none || view.header.phase >= layout.phase.roundEnd ||
    !view.players.find(p => p.slot === view.header.localSlot)?.hp) return null
  return <>
    <div class="ep-kit" aria-label="Equipment" data-active={live}>
      {tools.map(tool => {
        const Icon = Icons[tool]
        return <div key={tool} data-tool={tool} data-spent={!!intel.spent[tool]}>
          <Icon /><kbd>{keyLabel(settings.keys[tool])}</kbd><span>{tool}</span>
        </div>
      })}
    </div>
    {live && graphics.shutterHits > 0 && !intel.exposed && !intel.broken &&
      <div class="ep-breach">BREACH · {graphics.shutterHits === 1 ? '1 HIT' : '2 HITS'}</div>}
    {(intel.exposed || intel.broken) && <div class="ep-alert">{intel.exposed ? 'POSITION REVEALED' : 'ANCHOR DESTROYED'}</div>}
    {intel.contacts.map(([x, y, z], i) => {
      const at = graphics.project([x, y + .9, z])
      return at && <div class="ep-contact" key={i} style={at} aria-label="Last contact" />
    })}
  </>
}
