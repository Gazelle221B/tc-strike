# ECHO PIER

**[ブラウザで遊ぶ](https://gazelle221b.github.io/tc-strike/)**　·　[決勝ラウンドを観る](https://gazelle221b.github.io/tc-strike/#decider)　·　[装備を見る](https://gazelle221b.github.io/tc-strike/#armory)　·　[射撃場](https://gazelle221b.github.io/tc-strike/#range)　·　[技術デモとベンチマーク](https://gazelle221b.github.io/tc-strike/#lab)

[![ECHO PIER 公式ロビー。ヘルメットをかぶった隊員と霧港のクレーン。背景はAI生成イラスト](public/media/echo-pier.jpg)](https://gazelle221b.github.io/tc-strike/)

**Every sound leaves a trace.** 港湾ターミナル「Mist Yard」で、足音と銃声が波紋になる 3 対 3 のタクティカル FPS です。音を消して B トンネルに回り込むか、A ゲートのシャッターを撃ち抜いて別の射線を作るか。自分の立てた音も、相手の判断材料になります。

インストールやアカウント登録は不要です。対戦にはキーボードとマウスを使います。観戦と展示はタップでも操作できます。ゲームの表示は英語で、無線は英語・日本語・オフから選べます。

## 最初の試合

1. **Play solo** で自分とボット 5 人の試合が始まります。ブラウザのマウスキャプチャを許可してください。購入をゆっくり試すには、ロビーで先に **Buy menu** を開きます。
2. 攻撃側は A / B のどちらかで爆弾を持って **E** を 3.2 秒押し、起爆まで 40 秒守ります。防衛側は 100 秒間設置を阻止するか、設置後に爆弾のそばで **E** を 6 秒押して解除します。設置後は攻撃側を倒し切っても解除が必要です。
3. 6 ラウンド終了後に攻守を交代します。先に 7 ラウンド取ると勝利です。[Field Guide](https://gazelle221b.github.io/tc-strike/#guide) には両サイトのルートと装備の使い方があります。

| 操作 | 初期設定 |
| --- | --- |
| 移動、歩行、しゃがみ | W A S D ・ 左 Shift ・ Z |
| ジャンプ、購入中の準備完了 | Space |
| 射撃、対応武器のスコープ、リロード | 左クリック ・ 右クリック ・ R |
| 主武器、ピストル、ナイフ、直前の武器 | 1 ・ 2 ・ 3 ・ Q |
| 武器を手元で見る | I 長押し |
| 設置、解除 | E 長押し |
| 購入、おすすめ購入 | B ・ F |
| スコアボード、設定、全画面 | Tab 長押し ・ Esc ・ F11 |

**C / Pulse Scan** は、走った相手や銃を撃った相手を 3 回の走査で探します。**V / Veil** は 6 秒間視界を遮り、弾は通します。**X / Anchor** は敵の動きを検知します。静かに歩くか撃ち壊して対処できます。装備は各ラウンドに 1 個ずつ。黄灯のある **A Gate** と **North Arch** は、2 発で銃眼が開きます。両側から弾や装備を通せます。人は通れません。

![A Long からシャッターを狙う P-9。中央下に必要な命中数が表示されます](docs/media/a-gate.jpg)

**Settings** では感度、視野角、キー、照準、敵の色、ボットの難易度、音量、画質を変えられます。ソロは設定を開くと一時停止します。オンラインでは試合が続きます。

## 装備を見る

[Armory](https://gazelle221b.github.io/tc-strike/#armory) では **Operators** から隊員 6 人と手に持たせる武器を選べます。**Motion** で歩行・走行・横移動・しゃがみ・射撃・装填を再生できます。Longbow の **Bolt action** や、各銃の **Reload** を一時停止して、手元を好きな角度から確認できます。**Weapons** に切り替えると、一人称と同じモデルをドラッグで回転、ホイールやピンチで 240% まで拡大できます。銃の **Action view** をオンにすると可動部が開き、マガジンも見えます。

試合や射撃場で **I** を押し続けると、武器を横に傾けて眺められます。射撃・照準・リロードですぐに通常の構えに戻ります。この操作は移動や弾道に影響しません。

[射撃場](https://gazelle221b.github.io/tc-strike/#range) では、弾が残っているうちに **R** を押すと、マガジンだけを交換します。撃ち切ってから **R** を押すと、新しいマガジンを入れた後、P-9 はスライド、Vesper と Halcyon はコッキングレバーを引いて初弾を送ります。Longbow は発砲ごとに右手でボルトを起こし、引いて排莢します。最後の 1 発を撃った後はボルトが開いたままになり、新しいマガジンを入れてから閉じます。

装填時間は P-9 が 1.25 秒、Vesper が約 1.38 秒、Halcyon が約 1.56 秒、Longbow が 2 秒です。対戦相手と同じバージョンで遊ぶため、更新後は全員がページを再読み込みしてからルームを作ってください。ブラウザで動きを減らす設定を有効にすると、武器の大きな動きや薬莢の飛び出しを抑えます。

[![Halcyon の装填を一時停止した Keel の手元](docs/media/armory.jpg)](https://gazelle221b.github.io/tc-strike/#armory)
[![Halcyon の Action view](docs/media/halcyon.jpg)](https://gazelle221b.github.io/tc-strike/#armory)

## 観戦とリプレイ

[Showmatch](https://gazelle221b.github.io/tc-strike/#showmatch) は 6 人のボットによる実時間の試合です。[Decider](https://gazelle221b.github.io/tc-strike/#decider) では同じ試合をスコア 6–6 の第 13 ラウンドまで進め、再生ボタンを待ちます。シード 2155 の試合を別のシミュレーションで先読みし、交戦前にカメラを切り替えます。通常速度または 0.5 倍速では英語実況も入ります。

- **Next play** または **N** で次の見せ場、**1〜6** で個別視点、**0** で自動カメラ、**Sky** で俯瞰に切り替えます。**H** は配信用の表示切り替えです。
- 試合後の **Match report → Watch replay** では最終ラウンドの直近最大 25 秒（通常対戦は 20 秒）を再生できます。**Key plays** からキルや解除の直前に移動できます。左右キーは 1 秒送り・戻しです。
- **Save JSON** で記録を保存し、[Replays](https://gazelle221b.github.io/tc-strike/#replays) から読み込めます。署名では保存後の変更を検出できます。プレイヤーの本人確認や試合の公正さは保証しません。ファイルには表示名、プレー情報と端末の公開鍵が入り、同じ鍵で保存した試合は関連付けられます。

[![決勝ラウンドでの 3 人抜き。実際の試合映像からのキャプチャ](docs/media/ace.jpg)](https://gazelle221b.github.io/tc-strike/#decider)

## 友人と対戦する

**Multiplayer → Create room** で部屋を作り、**Copy invite link** か 5 文字のコードを相手に渡します。参加者は **Join room** を押します。リンクを開くだけでは接続しません。空席はボットが補充します。同じバージョンで遊んでください。

公開 Nostr リレーで相手を探し、Tik-Choco の MistLib で WebRTC 接続します。ルームコードはパスワードではありません。接続先にネットワークアドレスが伝わることがあります。TURN は使用しないため、回線によっては接続できません。ホストが離脱すると別の端末が試合を引き継ぎます。最後に共有できたチェックポイントまで進行が戻る場合があります。

ホストが判定を行い、参加端末にも全員の位置などが届くため、信頼できる参加者向けです。専用サーバー、公式ランク、対チート保証はありません。

## Proving ground

| 展示 | 何を測るか |
| --- | --- |
| [Rendering](https://gazelle221b.github.io/tc-strike/#rendering) | 同じ試合、4 カメラ、各 576 フレームで SDF レイマーチングとメッシュを比較。先に動かす方式を選べます。 |
| [Simulation](https://gazelle221b.github.io/tc-strike/#simulation) | 各 Worker で 786,432 tick の Rust/WASM 対戦を実行。独立した再実行と状態ハッシュを照合します。 |
| [Mist network](https://gazelle221b.github.io/tc-strike/#mist) | 1 ブラウザ内の 2〜6 ノードを WebRTC で接続。通信量、入力確認時間、ホスト交代、再参加を計測します。 |
| [Sound stage](https://gazelle221b.github.io/tc-strike/#sound) | 銃別の発砲音とボルト動作音を含むゲーム内の 16 音源をスペクトログラムで確認。音源と聴き手を移動して、距離や壁による変化も試せます。 |

描画とシミュレーションと通信の計測結果は JSON で保存できます。描画中はタブを前面に保ち、同じ解像度と設定で比較してください。フレーム間隔にはディスプレイの更新周期も影響します。対応 GPU のタイムスタンプは一部の描画パスの計測です。OS の視差効果の軽減が有効なときはメッシュのみを測定します。通信展示の数値は端末内の値です。詳しくは [Mist の検証手順](docs/mist-lab.md) を参照してください。

## 実装

- **Rust / WASM**　64 Hz の [cs-core](crates/cs-core/src) が移動、武器、経済、ボット、装備、判定を担当します。[マップ](crates/cs-core/maps/de_mist.json) と [ルール](crates/cs-core/params/default.json) はゲームと各展示で共有します。
- **Three.js / TSL**　WebGPU を優先し、起動できない場合は自動で WebGL2 を試します。[WebGL2 を明示して開く](https://gazelle221b.github.io/tc-strike/?renderer=webgl2)こともできます。建物や武器はメッシュ、煙・探知波・音の軌跡などは [領域を絞ったレイマーチング](src/render/fieldShaders.ts) を使います。遠距離や表示数に応じて処理を減らし、空は [Worker で雲の密度と光を計算](src/render/cloudBake.worker.ts) します。
- **Mist**　`@tik-choco/mistlib-web` 0.3.0 と `@tik-choco/mistlib` 0.7.1。ライブ対戦と端末内の展示で同じ [Room](src/net/room.ts) と通信プロトコルを使用します。
- **Preact / Web Audio**　HUD、観戦、リプレイ、ミキサーは端末内で動作します。ゲーム中に生成 AI への接続はありません。

## 開発と検証

Node.js 22.12 以上の 22 系、pnpm 9.15.9、Rust stable と wasm-pack 0.15.1 を使用します。クリーンなチェックアウトでは先に WASM を生成します。

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.1 --locked
pnpm install --frozen-lockfile
pnpm wasm
pnpm dev
```

`http://localhost:5173/` で起動します。ソロのシードは毎回変わります。`?seed=1296651092` のように 32 ビット符号なし整数を指定すると固定できます。

```sh
cargo fmt --all -- --check
cargo clippy -p cs-core --all-targets -- -D warnings
cargo test -p cs-core
pnpm test
pnpm build
pnpm test:browser
pnpm test:browser --channel chrome --webgl
pnpm test:showcase --bench --cast
pnpm test:rooms --recovery
pnpm test:mist --peers 6 --build --rush
```

`pnpm build` は WASM 生成、型検査、Web ビルドを実行します。操作・観戦テストは Edge または Chrome とハードウェアアクセラレーションを使用します。Mist 展示の検証には `pnpm exec playwright install chromium` で用意した Chromium が必要です。部屋のテストはローカルシグナリングを注入した専用ビルドで行い、公開リレーには接続しません。`pnpm smoke --shots` の撮影用シーンは専用ビルドにだけ含まれます。

`main` の Web CI が成功すると [GitHub Actions](.github/workflows/ci.yml) が `dist/` を GitHub Pages に配信します。リポジトリ名と内部パッケージ名は既存の `tc-strike` を維持しています。旧設計書は [こちら](docs/design.md) です。

Windows 用の Tauri 2 ラッパーも残しています。別途 MSVC の C++ ビルドツールと WebView2 が必要です。`pnpm tauri dev` で開発、`pnpm tauri build` でローカルビルドできます。タグから作成した過去の Windows リリースはブラウザ版と内容が異なる場合があります。

## 制作クレジット

**Built with [Fish Audio](https://fish.audio)** · Drama 3 の無線・英語実況。観戦音楽は [ACE Music](https://acemusic.ai) v1 Flash。メニュー音楽と効果音素材は OpenAI Sound を使用しました。イラストと音源には本作用の AI 生成素材を含みます。[音源とアートの詳細・参考プロジェクト](CREDITS.md)
