import { useEffect, useRef, useState } from 'preact/hooks'
import type { GpuError } from '../render/renderer'
import { layout } from '../game/layout'
import type { GameView } from '../game/layout'
import { defaultKeys, isBinding, keyLabel } from '../game/settings'
import type { Settings } from '../game/settings'
import { mapData, params } from '../game/sim'
import { CopyRoomCode, playerName, roomStatus } from './Hud'
import type { RoomInfo } from '../net/room'

function RoomControls({ room, join }: { room: RoomInfo; join: (code: string) => void }) {
  const [code, setCode] = useState('')
  return <div class="room-controls">
    {room.migration && <p class="room-migration" role="status">{room.migration}</p>}
    <div class="room-menu-status" role="status">
      {room.message ?? roomStatus(room)}
      {(room.status === 'host' || room.status === 'client') && room.code &&
        <> · <strong>{room.code}</strong> · {room.humans} 人</>}
    </div>
    {(room.status === 'host' || room.status === 'client') && room.code && <CopyRoomCode key={room.code} code={room.code} />}
    <form onSubmit={(event) => { event.preventDefault(); join(code) }}>
      <label>部屋コード<input value={code} maxLength={5} required autoComplete="off" autoCapitalize="characters"
        spellcheck={false} placeholder="ABCDE" onInput={(event) => setCode(event.currentTarget.value.toUpperCase())} /></label>
      <button type="submit" disabled={room.status === 'joining' || room.status === 'migrating'}>部屋コードで参加</button>
    </form>
  </div>
}

export function StartMenu({ pending, error, start, room, join, openBuy }: {
  pending: boolean; error: string; start: () => void; room: RoomInfo; join: (code: string) => void; openBuy?: () => void
}) {
  return (
    <div class="overlay">
      <section class="menu start-menu" aria-labelledby="menu-title">
        <h1 id="menu-title">{mapData.displayName}</h1>
        <p>3 対 3</p>
        <div class="actions">
          <button type="button" class="primary" disabled={pending} onClick={start}>
            クリックで開始
          </button>
          {openBuy && <button type="button" onClick={openBuy}>購入メニュー</button>}
        </div>
        {error && <p class="feedback" role="status">{error}</p>}
        <RoomControls room={room} join={join} />
      </section>
    </div>
  )
}

const purchaseItems = [
  { code: 1, id: 10, name: 'アーマー', price: params.economy.armorPrice },
  ...params.weapons.slice(2).map((weapon, index) => ({ code: index + 2, id: index + 2, ...weapon })),
]

export function BuyMenu({ view, settings, buy, autoBuy, close, status, locked }: {
  view: GameView; settings: Settings; buy: (item: number) => void; autoBuy: () => void; close: () => void; status: string
  locked: boolean
}) {
  const recommended = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (!locked) recommended.current?.focus() }, [locked])
  return <div class="overlay menu-layer">
    <section class="menu buy-menu" role="dialog" aria-modal="true" aria-label="購入メニュー">
      <header class="menu-header"><h1>購入</h1><strong class="money">${view.local.money.toLocaleString('en-US')}</strong></header>
      <div class="buy-items">
        {purchaseItems.map(({ code, id, name, price }) => <button type="button" key={id} onClick={() => buy(id)}
          disabled={view.local.money < price || (id === 10 && view.local.armor === 100)}>
          <kbd>{code}</kbd><span>{name}</span><small>${price.toLocaleString('en-US')}</small>
        </button>)}
      </div>
      <p class="feedback" role="status" aria-live="polite">{status}</p>
      <div class="actions">
        <button ref={recommended} type="button" class="primary" onClick={autoBuy}><kbd>{keyLabel(settings.keys.autoBuy)}</kbd> おすすめ購入</button>
        <button type="button" onClick={close}><kbd>{keyLabel(settings.keys.buy)}</kbd> 閉じる</button>
      </div>
    </section>
  </div>
}

export function Scoreboard({ view, settings, room }: { view: GameView; settings: Settings; room: RoomInfo }) {
  return <div class="overlay scoreboard-layer">
    <section class="menu scoreboard" aria-label="スコアボード">
      <h1>スコアボード</h1>
      {[false, true].map((def) => <table key={String(def)}>
        <thead><tr><th scope="col">{def ? 'DEF' : 'ATK'} <strong>{def ? view.header.scoreDef : view.header.scoreAtk}</strong></th>
          <th scope="col">状態</th><th scope="col">キル</th><th scope="col">デス</th><th scope="col">武器</th><th scope="col">Ping</th></tr></thead>
        <tbody>{view.players.filter((p) => Boolean(p.flags & layout.playerFlags.def) === def).map((p) => (
          <tr key={p.slot} class={p.slot === view.header.localSlot ? 'local-player' : ''}>
            <th scope="row">{playerName(p.slot, settings, room)}</th><td>{p.hp > 0 ? '生存' : '死亡'}</td>
            <td>{p.kills}</td><td>{p.deaths}</td><td>{params.weapons[p.weaponId]?.name}</td>
            <td>{p.slot === room.localSlot && room.ping !== undefined ? room.ping + ' ms' : '—'}</td>
          </tr>
        ))}</tbody>
      </table>)}
    </section>
  </div>
}

const labels: Record<keyof Settings['keys'], string> = {
  forward: '前進', back: '後退', left: '左移動', right: '右移動', jump: 'ジャンプ',
  crouch: 'しゃがみ', walk: '歩き', reload: 'リロード', use: '使う',
  primary: '主武器', pistol: 'ピストル', blade: 'ナイフ', buy: '購入', autoBuy: 'おすすめ購入',
  previous: '直前の武器', scoreboard: 'スコアボード', menu: 'メニュー', ready: '準備完了', fullscreen: '全画面',
  fire: '射撃', scope: 'スコープ',
}

export function SettingsMenu({ settings, update, resume, error, room, join }: {
  settings: Settings; update: (patch: Partial<Settings>) => void; resume: () => void; error: string
  room: RoomInfo; join: (code: string) => void
}) {
  const [binding, setBinding] = useState<keyof Settings['keys']>()
  const [feedback, setFeedback] = useState('')
  const resumeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => resumeRef.current?.focus(), [])
  const bind = (action: keyof Settings['keys'], code: string) => {
    if (!isBinding(code, action)) {
      setFeedback('割り当て可能なキーを押してください')
      return
    }
    const conflict = (Object.keys(settings.keys) as (keyof Settings['keys'])[]).find((key) =>
      key !== action && settings.keys[key] === code && !(
        (key === 'jump' && action === 'ready') || (key === 'ready' && action === 'jump')
      ))
    if (conflict) {
      setFeedback(labels[conflict] + ' に割り当て済みです')
      return
    }
    update({ keys: { ...settings.keys, [action]: code } })
    setFeedback(labels[action] + ' を ' + keyLabel(code) + ' に設定しました')
    setBinding(undefined)
  }
  const captureKey = (event: KeyboardEvent) => {
    if (!binding) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (event.code === 'Escape') {
      setBinding(undefined)
      setFeedback('割り当てをキャンセルしました')
    } else {
      bind(binding, event.code)
    }
  }
  const captureMouse = (event: MouseEvent) => {
    if (binding !== 'fire' && binding !== 'scope') return
    event.preventDefault()
    bind(binding, 'Mouse' + event.button)
  }
  const slider = (key: 'sensitivity' | 'scopeSensitivity' | 'fov' | 'volume' | 'effectsVolume' | 'renderScale' | 'crosshairSize',
    name: string, min: number, max: number, step: number) => (
    <label class="slider"><span>{name}</span><input type="range" min={min} max={max} step={step}
      value={settings[key]} onInput={(event) => update({ [key]: event.currentTarget.valueAsNumber })} />
      <output>{settings[key]}</output></label>
  )
  return <div class="overlay menu-layer">
    <section class="menu settings-menu" role="dialog" aria-modal="true" aria-label="設定" onKeyDownCapture={captureKey}
      onMouseDownCapture={captureMouse} onContextMenu={(event) => event.preventDefault()}>
      <header class="menu-header"><h1>設定</h1><button ref={resumeRef} type="button" class="primary" onClick={resume}>プレイに戻る</button></header>
      {error && <p class="feedback" role="alert">{error}</p>}
      <RoomControls room={room} join={join} />
      <div class="settings-columns">
        <div>
          <fieldset><legend>照準</legend>
            {slider('sensitivity', '感度', 0.1, 10, 0.1)}
            {slider('scopeSensitivity', 'スコープ感度', 0.2, 2, 0.1)}
            {slider('fov', '垂直視野角', 60, 90, 1)}
            <label><input type="checkbox" checked={settings.invertY} onChange={(e) => update({ invertY: e.currentTarget.checked })} /> Y 軸反転</label>
            {slider('crosshairSize', 'クロスヘアサイズ', 2, 16, 1)}
            <label class="setting-pair">クロスヘア色 <input type="color" value={settings.crosshairColor} onInput={(e) => update({ crosshairColor: e.currentTarget.value })} /></label>
            <label><input type="checkbox" checked={settings.dynamicCrosshair}
              onChange={(e) => update({ dynamicCrosshair: e.currentTarget.checked })} /> 動的クロスヘア</label>
          </fieldset>
          <fieldset><legend>対戦・表示</legend>
            <label class="setting-pair">名前 <input value={settings.name} maxLength={16}
              onChange={(e) => update({ name: e.currentTarget.value })} /></label>
            <label class="setting-pair">ボット難易度 <select value={settings.botDifficulty}
              onChange={(e) => update({ botDifficulty: e.currentTarget.value as Settings['botDifficulty'] })}>
              <option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option>
            </select></label>
            <label class="setting-pair">敵の色 <select value={settings.enemyColor}
              onChange={(e) => update({ enemyColor: e.currentTarget.value as Settings['enemyColor'] })}>
              <option value="red">赤</option><option value="yellow">黄</option>
            </select></label>
            {slider('renderScale', '描画スケール', 0.5, 1, 0.05)}
            <label><input type="checkbox" checked={settings.shadows}
              onChange={(e) => update({ shadows: e.currentTarget.checked })} /> 影</label>
          </fieldset>
          <fieldset><legend>音量</legend>
            {slider('volume', 'マスター', 0, 1, 0.05)}
            {slider('effectsVolume', '効果音', 0, 1, 0.05)}
          </fieldset>
        </div>
        <fieldset class="key-settings"><legend>キー設定</legend>
          {(Object.keys(labels) as (keyof Settings['keys'])[]).map((key) =>
            <div class="setting-pair" key={key}>
              <span>{labels[key]}</span><button type="button" disabled={key === 'menu'} aria-label={labels[key] + ' のキー'}
                aria-pressed={binding === key} onClick={() => { setBinding(key); setFeedback(key === 'fire' || key === 'scope' ? '割り当てるキーかマウスボタンを押してください' : '新しいキーを押してください') }}>
                {binding === key ? '入力待ち' : keyLabel(settings.keys[key])}
              </button>
            </div>)}
          <button type="button" onClick={() => {
            update({ keys: { ...defaultKeys } }); setBinding(undefined); setFeedback('既定のキーに戻しました')
          }}>キー設定を初期化</button>
          <p class="feedback" role="status" aria-live="polite">{feedback}</p>
        </fieldset>
      </div>
    </section>
  </div>
}

export function GpuMenu({ error, forced, retry, compatibility }: {
  error: GpuError; forced: boolean; retry: () => void; compatibility: () => void
}) {
  const [clipboard, setClipboard] = useState<'ready' | 'copied' | 'manual'>('ready')
  const detail = error.cause instanceof Error ? error.cause.message : String(error.cause ?? '')
  const report = [error.code, error.message, detail, 'WebGPU: ' + Boolean(navigator.gpu), navigator.userAgent]
    .filter(Boolean).join('\n')
  async function copy() {
    try {
      await navigator.clipboard.writeText(report)
      setClipboard('copied')
    } catch {
      setClipboard('manual')
    }
  }
  return (
    <div class="overlay">
      <section class="menu" aria-label="GPU エラー">
        <p role="alert" class="error-code">{error.code}</p>
        <h1>{error.message}</h1>
        {detail && <p>{detail}</p>}
        <div class="actions">
          <button type="button" class="primary" onClick={retry}>再試行</button>
          {!forced && <button type="button" onClick={compatibility}>互換モード（WebGL2）で起動</button>}
          <button type="button" onClick={copy}>診断情報をコピー</button>
        </div>
        {clipboard === 'copied' && <p class="feedback" role="status">診断情報をコピーしました。</p>}
        {clipboard === 'manual' && <pre role="status">{report}</pre>}
      </section>
    </div>
  )
}

export function StatusMenu({ title, detail, reload }: { title: string; detail?: string; reload?: boolean }) {
  return (
    <div class="overlay">
      <section class="menu" aria-live="polite">
        <h1>{title}</h1>
        {detail && <p>{detail}</p>}
        {reload && <div class="actions"><button type="button" class="primary"
          onClick={() => location.reload()}>再読み込み</button></div>}
      </section>
    </div>
  )
}
