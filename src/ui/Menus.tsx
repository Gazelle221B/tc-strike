import { useState } from 'preact/hooks'
import type { GpuError } from '../render/renderer'
import { mapData } from '../game/sim'

export function StartMenu({ paused, pending, error, start }: {
  paused: boolean; pending: boolean; error: string; start: () => void
}) {
  return (
    <div class="overlay">
      <section class="menu" aria-labelledby="menu-title">
        <h1 id="menu-title">{paused ? 'ポーズ' : mapData.displayName}</h1>
        <p>W/A/S/D で移動、Space でジャンプ、左 Ctrl でしゃがむ。クリックで射撃。</p>
        <div class="actions">
          <button type="button" class="primary" disabled={pending} onClick={start}>
            {paused ? 'プレイに戻る' : 'クリックで開始'}
          </button>
        </div>
        {error && <p class="feedback" role="status">{error}</p>}
      </section>
    </div>
  )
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
