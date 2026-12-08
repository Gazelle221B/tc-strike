# tc-strike

Mist Yard を舞台に、攻撃側と防衛側が 3 対 3 で設置・解除を争うタクティカル FPS です。足音や銃声が波紋になる「ミストエコー」で音が見えます。走ると早く移動できますが、位置を読まれやすくなります。起動後すぐにボットと対戦でき、同じ部屋コードで友人と P2P 対戦できます。

## ダウンロード（Windows x64）

**[最新版をダウンロード](https://github.com/Gazelle221B/tc-strike/releases/latest)** — 遊ぶだけなら Rust や Node.js のインストールもビルドも不要です。

- `*_x64-setup.exe` — インストーラー（通常はこちら）
- `*_x64_en-US.msi` — MSI インストーラー
- `*_x64-portable.exe` — インストール不要の実行ファイル。Microsoft Edge WebView2 Runtime が必要です（Windows 11 は標準搭載）

コード署名をしていないため、初回起動時に Windows SmartScreen の警告が出ることがあります。ファイルは GitHub Actions でビルドしており、`SHA256SUMS.txt` のハッシュと照合できます。

## 技術スタック

- **UI とビルド** — Preact、TypeScript、Vite。HUD は Tik-Choco の `tc-space` のダークテーマ用デザイントークンを使用。
- **描画** — Three.js の `WebGPURenderer`。WebGPU を利用できない環境ではエラー画面から WebGL2 互換モードを選択できます。
- **ゲームのシミュレーション** — Rust の `cs-core` を WebAssembly にコンパイル。ソロ対戦と P2P 対戦で共用します。
- **P2P** — Tik-Choco の `@tik-choco/mistlib-web` 0.3.0 と `@tik-choco/mistlib` 0.7.1。
- **デスクトップ** — Tauri 2 と Windows の WebView2。アプリ独自の IPC コマンドは 0 個です。

## 操作

| キー | 操作 |
| --- | --- |
| ゲーム画面の開始ボタン、マウス | マウスをロックして開始、視点操作 |
| W / A / S / D | 移動 |
| Space | ジャンプ。購入フェーズでは準備完了 |
| 左 Ctrl / 左 Shift | しゃがむ / 歩く |
| 左クリック / 右クリック | 射撃 / 対応武器のスコープ |
| R / E | リロード / 使用（設置・解除など） |
| 1 / 2 / 3 / Q | 主武器 / ピストル / ナイフ / 直前の武器 |
| B / F | 購入メニュー / おすすめ購入（購入フェーズ） |
| Tab / Esc | スコアボード / マウスロック解除・設定 |
| F11 | 全画面の切り替え |

キー割り当ては設定画面から変更できます。Esc は固定です。

## 開発とテスト

ソースからビルドする場合の手順です。Rust のビルドは `target/` に数 GB 使うことがあります。不要になったら `cargo clean` で削除できます。

Node.js 22.12 以上の 22 系、pnpm 9、Rust stable、`wasm32-unknown-unknown` ターゲット、`wasm-pack` が必要です。Windows のデスクトップ開発には MSVC の C++ ビルドツールと Microsoft Edge WebView2 Runtime が必要です。

Windows PowerShell では、Rust コマンドの実行前に Cargo の bin を PATH に追加してください。

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
```

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked
pnpm install --frozen-lockfile
pnpm wasm
pnpm dev
```

ブラウザで `http://localhost:5173` を開きます。新規チェックアウトでは `pnpm dev`、`pnpm test`、`pnpm tauri dev` の前に `pnpm wasm` を実行してください。

```sh
cargo test -p cs-core
pnpm test
pnpm build
pnpm smoke
```

`pnpm build` は WASM の生成、型チェック、Web ビルドを実行します。`pnpm smoke` は Microsoft Edge を起動する Playwright のスモークテストです。操作できるデスクトップ環境と Edge が必要です。

## Windows デスクトップ

```sh
pnpm tauri dev
cargo check --manifest-path src-tauri/Cargo.toml
pnpm tauri build
```

`pnpm tauri build` は Web アセットを組み込んだ `target/release/tc-strike.exe` と、`target/release/bundle/` 以下のインストーラーを生成します。インストーラーの作成に失敗した環境では、`pnpm tauri build --no-bundle` で実行ファイルを生成できます。

### リリース

`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`package.json` のバージョンを揃えて `main` に入れ、同じ番号のタグを push すると、GitHub Actions がビルドして Release に添付します。

```sh
git tag v0.1.0
git push origin v0.1.0
```

## v1 の制約と信頼前提

- P2P は信頼できる友人間のプレイを想定しています。参加者は同じリリースを使用してください。
- ホストが試合を進行します。スナップショットには全員の位置が含まれるため、改造クライアントは壁の向こうの位置も読み取れます。ホスト移行用のチェックポイントには全員の資金が含まれ、送信者 ID（`fromId`）の真正性は mistlib に依存します。
- TURN は利用せず、一部のネットワーク環境では接続できないことがあります。ランク対戦や強化されたチート対策は v1 の対象外です。
- マップは Mist Yard のみで、キーボードとマウスを前提とします。チャット、ボイス、モバイル操作は v1 の対象外です。
