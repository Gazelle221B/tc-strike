> 本文は初期の設計記録です。現在のブラウザ版 ECHO PIER の起動方法、仕様、検証手順は [README](../README.md) と [Mist ネットワークデモ](mist-lab.md) を参照してください。

# tc-strike 設計書 v1（Tauri 2 + Rust/WASM + Three.js WebGPU + mistlib-web）

ワークスペースへのファイル作成・変更はしていません。npm 公開物と Tik-Choco 公開リポジトリを読んで前提を裏取りし、その結果が §0 です（確認用の tarball はセッションのスクラッチパッドにのみ展開）。Rust/cargo はこの環境に未導入のため、crate の版だけは未確認です。

## 0. 先に読む：裏取りで訂正・確定した前提

| # | 確認した事実 | 設計への反映 |
|---|---|---|
| F1 | `@tik-choco/mistlib-web@0.3.0` の `peerDependencies` は `@tik-choco/mistlib: "0.7.1"`（完全一致指定）。tc-town は `0.7.1 + 0.3.0`、tc-space は `0.8.0-beta.6 + 0.3.0`。0.7.3 はラッパーが使う export を全て持つ | **`mistlib 0.7.1` + `mistlib-web 0.3.0` を exact pin**（tc-town と同一）。全ピア同一版が必須（README: リリース間で wire protocol が変わりうる） |
| F2 | `mistSignalingConfig()` は mistlib-web の export ではなく、各アプリにベンダーされる `src/lib/mistSignaling.ts`（正本は protocol リポジトリ、手編集禁止） | 同ファイルを `src/net/mistSignaling.ts` に逐語コピーする |
| F3 | `MistNode.onRawMessage()` と `onEvent()` は**同じ1スロットを上書き**する | `onEvent` だけを使い、`EVENT_RAW(0)` を自前で分岐する |
| F4 | 2個目の `MistNode.init()` は例外。nodeId は tc-space が `sessionStorage` に保存（`mistNode.ts`、mistai 非依存） | 同パターンを `src/net/mistNode.ts` に移植する |
| F5 | エンジン既定は `aoiRange: 10.0`、`maxConnectionCount: 30`、`hopCount: 2`、`maxMessageBytes: 65536`。`sendMessage` で roomId 省略時は参加中の全ルームへ送信 | `aoiRange` を上書きし、**常に roomId を渡す**（§5） |
| F6 | 配送定数は `DELIVERY_RELIABLE=0`、`DELIVERY_UNRELIABLE_ORDERED=1`、`DELIVERY_UNRELIABLE=2`、`DELIVERY_RELIABLE_UNORDERED=3`。イベント payload は `Uint8Array`。`joinRoomAsync` あり | §5 の使い分け表のとおり |
| F7 | `three@0.187.0` は `three/webgpu` と `three/tsl` を export。`WebGPURenderer`、`forceWebGL`、`backend.isWebGPUBackend`、`onDeviceLost` が存在。`renderAsync()` は r181 で非推奨 | `await renderer.init()` の後に同期 `render()` を使う。`@types/three@0.187.0` も存在 |
| F8 | tc-space の `vite.config.ts` は `optimizeDeps.exclude: ['@tik-choco/mistlib','@tik-choco/mistlib-web']` | そのまま採用（wasm の `import.meta.url` 解決を壊さないため） |
| F9 | tc-npc の `tauri.conf.json` は `csp: null`、Tauri はリポジトリ直下構成。`@tauri-apps/cli` と `@tauri-apps/api` はともに 2.13.0 | 今回は標準の `src-tauri/` 構成、`csp: null` 踏襲、IPC コマンド 0 個 |
| F10 | tc-space の `src/style.css` に light / dark 両トークンあり（dark: `--accent #2dd4bf`、`--danger #f87171`、`--warn #d99a2b`、`--success #17b880`、`--glass-1 rgba(22,25,33,.72)`、`--ring`、`--blur 16px`） | HUD は **dark 固定**。`:root` と dark ブロックを `tokens.css` にコピーする |

独自性のため固有名は使いません。陣営は内部 `Team::Atk / Team::Def`、表示「攻撃 ATK / 防衛 DEF」（依頼文の T / CT に対応）。武器名・マップ形状・音・見た目はすべてオリジナルです。

---

## 1. ゲームコンセプト & コアループ

### 1.1 核と独自性

- **面白さの核（一文）**: 「音と姿を晒すほど速く強く動けるが、先に情報を渡した側が撃ち負ける。『いつ、どれだけ自分を晒すか』のリスクとリターン」
- **緊張と解消**: Buy（弛緩・計画）→ 接敵前の静寂（緊張の蓄積）→ 0.3 秒で決まる撃ち合い（解放）→ 設置後の時限（再緊張）→ ラウンド終了（解放）。1 ラウンド 45〜100 秒。
- **独自の魅力（1つ）: ミストエコー（音が見える）**。走行の足音・銃声・リロード・設置/解除の音が、発生地点に「波紋」として壁越しに表示されます（発生時点のみで追跡はしない）。歩き（Shift）としゃがみは無音です。耳で聞き分ける熟練技を誰でも読める視覚言語にし、ヘッドホン無しや聴覚に頼れない環境でも情報戦が成立します。ボットも同じノイズに反応します。
- ミスト（薄い霧）は背景だけを沈め、キャラクターには掛けません（§6.2）。

### 1.2 行動別のリスク / リターン / 漏れる情報

| 行動 | リターン | リスク | 敵へ漏れる情報 | 主パラメーター |
|---|---|---|---|---|
| 走る | 最速で位置を取る | 射撃精度が最悪、止まるまで約 0.2 秒 | 足音エコー（半径 16 m、1.6 m 進むごと） | `move.*`, `noise.footstep` |
| 歩き / しゃがみ | 無音、しゃがみは精度向上と被弾面積減 | 遅い（×0.52 / ×0.34）、時間を失う | なし | `walkMult`, `crouchMult` |
| 角覗き（ピーク） | 先に見て先に撃てる | 待ち構えた敵に頭を晒す | 姿（走って覗けば足音も） | 遮蔽 3 段階の高さ |
| カウンターストレーフ | 約 80 ms で精度が戻る（放すだけは約 200 ms） | 入力ミスで逆方向へ滑る | 直前の足音 | `accel`, `friction`, 精度閾値 34% |
| 単発 / バースト | 遠距離で高精度 | 仕留め損ねる時間的リスク | 銃声エコー（45〜80 m） | `baseSpread`, `sprayGrow` |
| フルオート | 近距離の瞬間火力 | 上昇と左右振れ、制御できないと全弾外す | 連続銃声、弾切れタイミング | `recoilV/H`, `vCap` |
| リロード | 弾倉回復 | 2.2〜3.6 秒撃てない | リロード音エコー（9 m） | `reloadSec` |
| ジャンプ | 低い箱（1.0 m）に乗る、射線をずらす | 空中は精度壊滅、軌道が読まれる | 着地音（14 m） | `jumpSpeed`, `airSpread` |
| ナイフに持ち替え | 最速 4.76 m/s | 交戦で即応できない | 足音 | `weapons[0].moveSpeed` |
| スコープ | 精度ほぼ 0° | 視野が狭まり移動半減 | 単発の大音量（80 m） | `scopeFov`, `scopedSpeed` |
| ボム設置（E 長押し 3.2 s） | 攻撃側が時間を味方にする | 設置中は移動も射撃も不可 | 設置開始音（14 m）、設置完了は全員に通知 | `bomb.plantSec` |
| ボム解除（E 長押し 6.0 s） | 逆転勝利 | 無防備、待ち伏せされる | 解除開始音（14 m） | `bomb.defuseSec` |
| 購入（エコ / フルバイ） | 今勝つか次に備えるか | 負けると武器も金も失う | 次ラウンドの装備 | `economy.*` |

### 1.3 最初の 3 分と待機ゼロ

| 時刻 | 起きること |
|---|---|
| 0:00〜0:02 | 起動。GPU 判定、wasm 初期化、マップ描画済み。中央に「クリックで開始」（pointer lock と AudioContext はユーザー操作が必須なので、この 1 クリックだけは置く） |
| 0:03 | クリックで即 3v3（自分 + 味方ボット 2 対 敵ボット 3）。ソロ初回ラウンドの Buy は 3 秒 |
| 0:06〜0:25 | 先行する味方ボットについて行くと 10〜15 秒で接敵。ラウンド 1 のボットは easy 固定（`bots.warmupRounds = 1`） |
| 〜1:30 | ラウンド 1 終了、4 秒後にラウンド 2 の Buy。ヒント「B: 購入 / F: おすすめ購入」 |
| 〜3:00 | 敵の足音エコーが見える。ヒント「Shift: 静かに歩く」。設置か解除を 1 回体験 |
| 随時 | 右上の部屋コードを友人に伝える。友人が入力すると**生存中のボットに憑依して即プレイ** |

- 起動時点で自分が自室のホストなので、ソロと P2P は同じセッションです。ネット接続は背景で進め、失敗してもソロは止まりません。
- 死亡後は味方視点の観戦に自動で切り替わります。**生存中の人間が 0 人ならホストが 4 倍速でティックを進めます**（`round.fastForward = 4`）。
- RoundEnd は 4 秒、MatchEnd は 8 秒後に自動で次マッチ。人間全員が準備完了なら Buy を即終了します。
- ヒントは同時に 1 つだけ出し、その操作を 1 回行えば消えます（`settings.hintsDone` に保存）。

### 1.4 マップ `de_mist`（表示名: Mist Yard）

座標系は Three.js と同じ右手系・Y 上・単位 m。X は西(−)→東(+)、Z は北(−)→南(+)。床は y=0。外周は x∈[−26,26]、z∈[−24,24] で高さ 5 m の壁。天井・スロープ・段差はありません（静的 AABB のみ）。

```
        x: -26 ................ 0 ................ +26      (1文字 = 2m、概略。正は下の座標表)
z=-24  ..........dddddd.#........   北通路 / d = DEF スポーン
z=-22  ........#.dddddd.#........
z=-20  ......#####....#####......
z=-18  .BBBBB#####....#####.AAAoA
z=-16  .BBXBB#####....#####.AAAAA
z=-14  .BBXBB#######..#####.AAXAA   ← Mid アーチ（東側に 3.5m の開口）
z=-12  .mBBBB#####....#####.AAAAA
z=-10  .BBBBX#####....#####.AAAmA
z= -8  .....X#####....#####......
z= -6  ........m..m.....m........   ← B ウィンドウ / Mid / A ショート（連絡路 幅4m）
z= -4  ......................##..   ← A ゲート（東側に 3m の開口）
z= -2  ....#######....#######....
z=  0  ....#######.I..#######....   I = Mid 柱
z= +2  ##..#######....#######....   ## = B トンネル壁（通路幅 4m）
z= +4  ##..#######....#######.m..
z= +6  ##..#######...o#######.m..
z= +8  ##..#######....#######....
z=+10  ##..#######....#######...o
z=+12  ....#######....#######...o
z=+14  ....#######..#########....   ← ロビー壁（西側に 3m の開口）
z=+16  .......m..........m.......   南ロビー
z=+18  ..........aaaaaa..........   a = ATK スポーン
z=+20  ..........aaaaaa..........
z=+22  ..........................
凡例: # 高壁(4m)  X 高箱(2.2m)  m 中箱(1.4m)  o 低箱(1.0m)  A/B 設置ゾーン
```

**遮蔽の高さは 3 種類だけ**です。

| 種別 | 高さ | 意味 | 見た目 |
|---|---|---|---|
| low | 1.0 m | ジャンプで乗れる。しゃがんでも頭が出る | 天面に白い縁 |
| mid | 1.4 m | しゃがむと全身が隠れ、立つと頭だけ出る | 天面に `--warn` の縁 |
| high | 2.2 m 以上 | 完全遮蔽 | 縁なし、暗めの面 |

**静的 AABB 一覧（`maps/de_mist.json` の初期値、`[minX, maxX, minZ, maxZ, 高さ]`）**

| id | 範囲 | 役割 |
|---|---|---|
| H1 | [4, 18, −2, 16, 4] | Mid と A ロングの間の街区 |
| H2 | [−18, −4, −2, 16, 4] | Mid と B トンネルの間の街区 |
| H3 | [4, 14, −19, −6, 4] | 北東街区 |
| H4 | [−14, −4, −19, −6, 4] | 北西街区 |
| GA | [18, 23, −3, −2, 4] | A ゲート（開口 x∈[23,26]） |
| T1 | [−26, −22, 2, 12, 4] | B トンネル壁（通路 x∈[−22,−18]） |
| ARCH | [−4, 0.5, −14, −13, 4] | Mid アーチ（開口 x∈[0.5,4]） |
| LOBW | [−1, 4, 14, 15, 4] | ロビー壁（開口 x∈[−4,−1]） |
| P1 | [−0.75, 0.75, 0, 1.5, 3] | Mid 柱（スポーン間の対角視線を遮断） |
| P2 / P3 | [8, 10, −24, −21.5, 4] / [−10, −8, −21.5, −19, 4] | 北通路の互い違いの柱 |
| A_BOX | [19, 21, −14, −12, 2.2] | A サイト中央の箱（既定の設置位置の裏） |
| A_CRATE | [23, 24.5, −10, −8.5, 1.4] | A ゲート正面の防衛用遮蔽 |
| A_LOW | [22, 24, −17.5, −16, 1.0] | A 奥 |
| LONG_CRATE / LONG_LOW | [20, 22, 5, 7, 1.4] / [24, 26, 11, 13, 1.0] | A ロングの遮蔽 |
| SHORT_CRATE | [9, 10.5, −6, −4.5, 1.4] | A ショート |
| B_BOX / B_BOX2 | [−21, −19, −15, −13, 2.2] / [−17, −15, −9, −7, 2.2] | B サイト |
| B_CRATE | [−24.5, −23, −11, −9.5, 1.4] | B 奥 |
| WIN | [−10, −9, −6, −4, 1.4] | B ウィンドウ（連絡路を半分塞ぐ） |
| MID_CRATE / MID_LOW | [−3.5, −2, −6, −4.5, 1.4] / [2, 3.5, 7, 8.5, 1.0] | Mid の遮蔽 |
| LOBBY_W / LOBBY_E | [−12, −10.5, 16.5, 18, 1.4] / [10.5, 12, 16.5, 18, 1.4] | 南ロビー |

**ゾーン・スポーン**

| 種別 | 値 |
|---|---|
| 設置ゾーン A / B | x∈[15,25], z∈[−18,−8] / x∈[−25,−15], z∈[−18,−8] |
| ATK スポーン（北向き） | (−4,21) (−2,22) (0,21) (2,22) (4,21) |
| DEF スポーン（南向き） | (−4,−22) (−2,−21) (0,−22) (2,−21) (4,−22) |

**ボット用ウェイポイント（x, z）と隣接**

| id | 座標 | 隣接 |
|---|---|---|
| atk_spawn | (0, 21) | lobby_mid, lobby_w, lobby_e |
| lobby_mid | (−2.5, 17) | atk_spawn, mid_s |
| mid_s | (−2.5, 12) | lobby_mid, mid_c |
| mid_c | (2.5, 2) | mid_s, mid_x |
| mid_x | (2.5, −4) | mid_c, ct_mid, short_w, win_e |
| ct_mid | (2.25, −16) | mid_x, def_spawn |
| def_spawn | (0, −21.5) | ct_mid, alley_e, alley_w |
| alley_e | (12, −20.2) | def_spawn, a_back |
| a_back | (17.5, −20.5) | alley_e, a_site |
| a_site | (17.5, −13) | a_back, short_e, a_gate_n |
| short_e / short_w | (16, −3.5) / (6, −3.5) | a_site, a_gate_n, short_w / short_e, mid_x |
| a_gate_n / a_gate_s | (24.5, −5) / (24.5, 0) | a_site, short_e, a_gate_s / a_gate_n, long_s |
| long_s | (22, 14) | a_gate_s, lobby_e |
| lobby_e / lobby_w | (20, 19) / (−20, 19) | atk_spawn, long_s / atk_spawn, tunnel_s |
| tunnel_s / tunnel_n | (−20, 14) / (−20, 0) | lobby_w, tunnel_n / tunnel_s, b_entry |
| b_entry | (−22, −3) | tunnel_n, win_w, b_site |
| win_w / win_e | (−16, −3) / (−6, −3) | b_entry, win_e / win_w, mid_x |
| b_site | (−22, −11) | b_entry, b_back |
| b_back | (−22, −20.5) | b_site, alley_w |
| alley_w | (−12, −22.8) | b_back, def_spawn |

エッジは手計算で遮蔽との干渉を確認済みですが、最終的な正はテストです。`map_de_mist.rs` が全エッジの歩行可能性と視線条件を機械検証するので、落ちたら箱を動かしてください。

**到達時間（ライフル 4.1 m/s、ウェイポイント経路長）**

| 経路 | 距離 | 時間 | 設計意図 |
|---|---|---|---|
| ATK → A（ロング経由） | 55 m | 13.5 s | 開けた長距離戦、ライフルとスナイパー向き |
| ATK → B（トンネル経由） | 51 m | 12.4 s | 狭所の速攻、SMG 向き |
| DEF → A / DEF → B | 25 m / 32 m | 6.1 s / 7.8 s | 防衛は先着できるが B は遅い（B 速攻が刺さる非対称） |
| ATK → Mid 中央 / DEF → Mid 中央 | 21 m / 24 m | 5.1 s / 5.8 s | Mid はほぼ同着の取り合い |
| A ↔ B ローテーション | 約 56 m | 約 14 s | 爆発 40 s − 解除 6 s − 移動 14 s で、奪還の戦闘猶予は約 20 s |

主な交戦距離は、Mid（ロビー壁開口↔アーチ開口）28 m、A ロング 18.5 m、サイト内 4〜12 m、B トンネル 10 m（幅 4 m）です。

### 1.5 武器・購入・エコノミー（最小構成）

武器は `params/default.json` の `weapons[]` で定義します。発射間隔は 64 Hz のティック整数です。

| id | 名前 | 価格 | dmg | HS× | 装甲貫通 | 間隔 tick（RPM） | 連射 | 弾倉/予備 | リロード s | 移動 m/s | キル報酬 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | Blade（ナイフ、射程 1.8 m） | — | 55 | 1 | 0.85 | 32 | 長押し可 | — | — | 4.76 | $1500 |
| 1 | P-9（ピストル、初期装備） | $0 | 30 | 4 | 0.50 | 10（384） | 単発 | 12/36 | 2.2 | 4.57 | $300 |
| 2 | Vesper（SMG） | $1250 | 25 | 4 | 0.60 | 5（768） | 自動 | 25/75 | 2.3 | 4.40 | $600 |
| 3 | Halcyon（ライフル） | $2700 | 34 | 4 | 0.775 | 6（640） | 自動 | 30/90 | 2.5 | 4.10 | $300 |
| 4 | Longbow（スナイパー） | $4750 | 115 | 4 | 0.975 | 94（41） | 単発 | 5/15 | 3.6 | 3.80（スコープ中 1.90） | $100 |

精度とリコイルの値は §4.4 にあります。検算: ライフルの HS は装甲ありで 34×4×0.775 = 105 で一撃。胴は装甲ありで 4 発、なしで 3 発（約 190 ms）。スナイパーは胴 112 で一撃ですが、高価・低報酬・大音量です。

- **購入メニュー（B、Buy フェーズのみ）**: `1` アーマー $650（装甲 100）/ `2` Vesper / `3` Halcyon / `4` Longbow / `F` おすすめ購入（買える最良の主武器、残金でアーマー）。主武器は 1 本で、買い替えは上書きです。
- **エコノミー**

| 項目 | 値 |
|---|---|
| 開始資金 / 上限 | $800 / $9000 |
| ラウンド勝利 | +$3000 |
| ラウンド敗北 | $1400 + $500 × 連敗数（上限 $2900） |
| 設置者 / 解除者 | +$300 |
| 死亡時 | 主武器とアーマーを失い P-9 のみ。生存者は持ち越し |
| マッチ形式 | 7 ラウンド先取（最大 13）、6 ラウンド終了でサイド交代（資金 $800・装備・連敗をリセット）。延長なし |

R1 に負けても $2200 で Vesper とアーマーが買え、勝てば R2 でライフルとアーマーに届きます。グレネードは v1 対象外です。

---

## 2. 技術アーキテクチャ & 責務境界

### 2.1 WebGPU 構成の決定：Three.js `three/webgpu` の `WebGPURenderer`

| 案 | 評価 | 判定 |
|---|---|---|
| **A. Three.js `WebGPURenderer`（r187 exact pin）** | シーングラフ、インスタンシング、影、マテリアルが揃い描画コードは約 600 行。WebView2 は Chromium で WebGPU が既定有効。Tik-Choco の全アプリが three を使用。同じコードで WebGL2 バックエンドが動く（`forceWebGL`） | **採用** |
| B. 素の WebGPU | パイプライン、バインドグループ、深度、MSAA、影パスを自作で 1500 行超。得るものがない | 不採用 |
| C. Rust `wgpu`（wasm またはネイティブ窓） | シミュレーション wasm が描画依存で肥大。ネイティブ窓は Preact HUD の合成を捨てることになり、ブラウザ版も作れない | 不採用 |

- リスクは API の変動（毎リリース非推奨が出る）です。**three の import は `src/render/` の 4 ファイルに閉じ、必ず `three/webgpu` から行います**（`three` 直下との混在禁止）。TSL の自作シェーダーとポストプロセスは v1 では使いません。
- 起動時に `navigator.gpu` → `requestAdapter()` → `renderer.init()` → `backend.isWebGPUBackend === true` の順に確認します。失敗しても**黙って WebGL に落とさず**、§6.1 のエラー画面で明示的に選ばせます。

### 2.2 責務境界

| 層 | 持つもの | 持たないもの |
|---|---|---|
| `crates/cs-core`（Rust、wasm と native テストの両方） | 全ゲームルール、ボット、クライアント予測と補間、wire の符号化と検証、パラメーターとマップの検証 | DOM、時刻、乱数源（seed は外から）、I/O |
| `src/game`（TS） | ループ、入力から InputCmd への変換、wasm 呼び出し、設定 | ルール判断 |
| `src/net`（TS） | mistlib-web、部屋とホスト決定、パケットの種別・送信者・サイズ・レート検証、JSON 制御メッセージ | バイナリの中身の解釈（wasm へ渡すだけ） |
| `src/render` / `src/audio` / `src/ui` | view とイベントを読んで見せる・鳴らす | **状態の変更** |
| `src-tauri` | 窓、アイコン、バンドル | ゲームロジック、IPC コマンド（0 個） |

**単一情報源**: 描画・音・HUD の入力は `view`（読み取り専用バイト列）と `events` だけです。`view()`、`snapshot()`、`los()` の呼び出し有無で `state_hash()` が変わらないことをテスト I-16 で保証します。当たり判定用の寸法は描画側も同じ `params` JSON から読みます。

### 2.3 データフロー（ソロと P2P で同一経路）

```
[pulse Worker 約8ms] → session.onPulse()
   acc += 実経過;  while (acc >= 1/64, 最大4回):
     cmd16 = input.sample(seq++)
     ── Host（ソロ含む）──────────────────────────────────────────
     game.push_input(localSlot, packet)   // 自分もリモートと同じキューを通す
     game.tick()                          // ボットもここで InputCmd を生成
     ev = game.take_events()  → present(ev) ＋ Reliable で送信
     2 tick ごと: 各クライアントへ game.snapshot(slot) を UnreliableOrdered で送信
     ── Client ──────────────────────────────────────────────────
     pkt = game.local_input(cmd16)  → ホストへ UnreliableOrdered（直近3件を同梱）
     game.tick()                          // 自分だけ予測
   （受信時）Host: game.push_input(slot, bytes) ／ Client: game.apply_snapshot(bytes), present(ev)
[rAF] → game.view(localSlot, acc/TICK) → decodeView → render / hud / audio.listener
```

- シミュレーションは Worker のパルスで、描画は rAF で駆動します。ホストのタブや窓が非表示になると rAF が止まるため、rAF 駆動だと全クライアントが固まります（§7.5 M4）。
- ホストの自分のプレイヤーに特別経路はありません。ピアが 0 人のホストがソロです。

### 2.4 WASM の ABI とメモリ

`wasm-pack build --target web`。境界は「JS オブジェクトを渡さない、バイト列だけ」です。

```rust
// api.rs（#[cfg(target_arch = "wasm32")] のみ。中身は world.rs / replica.rs への委譲）
#[wasm_bindgen] pub struct Game { /* Host(World) | Client(Replica) */ }
#[wasm_bindgen] impl Game {
  #[wasm_bindgen(constructor)]
  pub fn new(params_json: &str, map_json: &str, seed: u32, role: u8) -> Result<Game, JsError>; // 0=Host 1=Client
  pub fn layout_json() -> String;          // wire のオフセットと列挙値（TS 定数とのドリフト検査用）
  pub fn content_hash(&self) -> u32;       // params + map + PROTO の FNV-1a
  // Host
  pub fn set_slot(&mut self, slot: u8, team: u8, kind: u8, difficulty: u8) -> bool; // kind 0空 1人間 2ボット
  pub fn push_input(&mut self, slot: u8, packet: &[u8]) -> bool;
  pub fn command(&mut self, slot: u8, kind: u8, arg: u8) -> bool;   // Buy / Ready / AutoBuy
  pub fn take_events(&mut self) -> Vec<u8>;
  pub fn snapshot(&mut self, for_slot: u8) -> Vec<u8>;
  pub fn checkpoint(&self) -> Vec<u8>;     // Buy 開始時点のマッチ状態（ホスト移行用）
  pub fn resume(&mut self, checkpoint: &[u8]) -> bool;
  // Client
  pub fn local_input(&mut self, cmd16: &[u8]) -> Vec<u8>;           // 予測キューに積み、送信パケットを返す
  pub fn apply_snapshot(&mut self, bytes: &[u8]) -> bool;
  // 共通
  pub fn tick(&mut self);
  pub fn view(&mut self, local_slot: u8, alpha: f32);               // 内部の固定バッファへ書く
  pub fn view_ptr(&self) -> *const u8;  pub fn view_len(&self) -> usize;
  pub fn los(&self, ax:f32,ay:f32,az:f32,bx:f32,by:f32,bz:f32) -> bool; // 音の遮蔽用、状態不変
  pub fn state_hash(&self) -> u32;
}
```

- **view バッファ**は構築時に最大長（276 B）で確保し、再確保しません。TS は `new DataView(memory.buffer, ptr, len)` をキャッシュし、**`memory.buffer` の同一性が変わったら作り直します**（メモリ拡張で旧 ArrayBuffer が切り離されるため）。フレーム内では変更系の呼び出しをすべて終えてから `view()` を呼び、すぐ読みます。
- 小さくて毎ティック程度のバイト列（イベント、スナップショット、入力）は `Vec<u8>` のコピー返しにします。数百バイト × 64 Hz なのでゼロコピー機構は作りません。
- 外部入力を受ける関数は `bool` を返し、panic しません（`wire_fuzz` で検証）。`unwrap` は内部不変条件のみ、`#![forbid(unsafe_code)]`。wasm のトラップは TS の try/catch で受けて致命エラー画面を出します。
- native テストが `JsError` に触れないよう、ロジックは `Result<_, String>` で書き、`api.rs` だけが wasm-bindgen に依存します。
- 依存 crate は `wasm-bindgen`、`serde`、`serde_json`、`libm` のみです（この環境に cargo が無く版は未確認。`cargo add` で入れて `Cargo.lock` をコミットしてください）。三角関数は `libm::sinf` などに統一し、native テストと wasm で同じ `state_hash` になるようにします。

---

## 3. ディレクトリ構成 & ファイル一覧

```
tc-strike/
├─ Cargo.toml                    # workspace: crates/cs-core, src-tauri
├─ rust-toolchain.toml           # stable 固定 + target wasm32-unknown-unknown
├─ package.json  pnpm-lock.yaml  tsconfig.json  vite.config.ts  index.html
├─ crates/cs-core/
│  ├─ Cargo.toml                 # crate-type = ["cdylib","rlib"]
│  ├─ params/default.json        # 武器・移動・ラウンド・経済・ボム・ノイズ・ボット（調整点はここだけ）
│  ├─ maps/de_mist.json          # AABB・ゾーン・スポーン・ウェイポイント・守備位置
│  ├─ src/
│  │  ├─ lib.rs                  # mod 宣言のみ
│  │  ├─ api.rs                  # wasm-bindgen の Game（wasm32 のみ）
│  │  ├─ params.rs               # serde 構造体 + validate()（秒→tick 変換もここ）
│  │  ├─ map.rs                  # 読込・検証・ray 対 AABB・LOS・移動衝突・経路探索(BFS)
│  │  ├─ math.rs                 # Vec3、角度量子化、PCG32、hash32、libm ラッパ
│  │  ├─ player.rs               # PlayerState、InputCmd、移動 step
│  │  ├─ weapon.rs               # 発射可否・リロード・切替・リコイル/スプレッド関数
│  │  ├─ combat.rs               # ヒットスキャン・頭/胴判定・ダメージ・ラグ補償履歴
│  │  ├─ round.rs                # フェーズ状態機械・勝敗・経済・ボム
│  │  ├─ bot.rs                  # think(&World, slot) -> InputCmd
│  │  ├─ world.rs                # World::tick（唯一の更新順序）、イベント、state_hash、checkpoint
│  │  ├─ replica.rs              # クライアント: apply_snapshot、予測、再シミュレーション、補間
│  │  └─ wire.rs                 # InputCmd / Snapshot(View) / Event / Checkpoint の codec + layout_json
│  └─ tests/
│     ├─ invariants.rs  movement.rs  map_de_mist.rs  replay.rs  wire_fuzz.rs
├─ src/
│  ├─ main.tsx                   # 起動順: GPU 判定 → wasm init → <App/>
│  ├─ app.tsx                    # 画面状態（boot / gpuError / playing / fatal）と HUD 合成
│  ├─ game/
│  │  ├─ session.ts              # Host/Client/Solo を束ねる唯一のループ
│  │  ├─ sim.ts                  # cs-core の init、Game 生成、DataView 管理
│  │  ├─ layout.ts               # wire オフセット定数、decodeView、decodeEvents
│  │  ├─ input.ts                # キー/マウス → InputCmd、pointer lock、感度
│  │  ├─ settings.ts             # 設定スキーマ・clamp・localStorage
│  │  ├─ pulse.worker.ts         # setInterval で postMessage するだけ
│  │  └─ pkg/                    # wasm-pack 出力（git 管理外）
│  ├─ net/
│  │  ├─ mistSignaling.ts        # Tik-Choco 正本の逐語コピー（手編集禁止）
│  │  ├─ mistNode.ts             # 1 ページ 1 ノード、sessionStorage の nodeId、onEvent 一本化
│  │  ├─ protocol.ts             # パケット種別・検証・レート制限・JSON スキーマ
│  │  └─ room.ts                 # 部屋コード・ホスト決定/移行・ロスター・憑依
│  ├─ render/
│  │  ├─ renderer.ts             # WebGPURenderer 初期化・リサイズ・2 パス描画・デバイス喪失
│  │  ├─ world.ts                # マップの InstancedMesh・床 CanvasTexture・光源・霧
│  │  ├─ actors.ts               # プレイヤー・ボム・ビューモデル
│  │  └─ fx.ts                   # トレーサー・着弾・マズル・エコー波紋・爆発
│  ├─ audio/sfx.ts               # 手続き的 SFX・優先度・バス・定位
│  ├─ ui/
│  │  ├─ tokens.css  hud.css
│  │  ├─ Hud.tsx                 # 常時 HUD（体力・弾・タイマー・クロスヘア・レーダー・キルフィード）
│  │  └─ Menus.tsx               # 開始・購入・スコアボード・設定・エラー
│  └─ test/
│     ├─ layout.test.ts  protocol.test.ts  room.test.ts  loopback.test.ts
│     └─ settings.test.ts  input.test.ts
├─ scripts/smoke.mjs             # Playwright スモーク + 可読性確認用スクリーンショット
└─ src-tauri/
   ├─ Cargo.toml  build.rs  tauri.conf.json
   ├─ capabilities/default.json  icons/icon.ico
   └─ src/main.rs  src/lib.rs
```

作らないものは、ECS、プラグイン機構、汎用ネットワーク層、アセットローダー、状態管理ライブラリ、スキーマライブラリ、チャット、複数マップ切替 UI です。

**`package.json` の要点**（版は Tik-Choco 実績に合わせる）

- dependencies: `preact ^10.29.3`、`three 0.187.0`、`@tik-choco/mistlib 0.7.1`、`@tik-choco/mistlib-web 0.3.0`、`@tauri-apps/api ^2.13.0`、`lucide-preact`
- devDependencies: `vite ^8.1.1`、`@preact/preset-vite ^2.10.5`、`typescript ~6.0.2`、`vitest ^4.1.9`、`@types/three 0.187.0`、`playwright ^1.61.1`、`@tauri-apps/cli 2.13.0`
- scripts:
  - `wasm`: `wasm-pack build crates/cs-core --target web --release --out-dir ../../src/game/pkg`
  - `dev`: `vite`
  - `build`: `pnpm wasm && tsc -b && vite build`
  - `test`: `vitest run`
  - `test:rust`: `cargo test -p cs-core`
  - `smoke`: `node scripts/smoke.mjs`
  - `tauri`: `tauri`
- `vite.config.ts`: `base: './'`、`plugins: [preact()]`、`optimizeDeps.exclude: ['@tik-choco/mistlib','@tik-choco/mistlib-web']`、`build.target: 'esnext'`、`test.exclude` に `**/.claude/**`

---

## 4. データモデル & 決定的シミュレーション仕様

### 4.1 基本

- **固定 64 Hz**。`dt = 1/64 = 0.015625` は f32 で正確に表せます。秒指定のパラメーターはロード時に `round(sec × 64)` でティックへ変換します。
- 最大 10 スロット（5v5）。既定は `round.teamSize = 3`（1〜5）。
- 乱数は crate 内の PCG32 のみです。
  - マッチ用: `seed`
  - 弾のばらつき用: `hash32(seed, slot, shot_counter)`（クライアントがトレーサーを再現できる）
  - ボット用: `hash32(seed, slot, tick)`
- プレイヤー同士は衝突しません（味方ブロックなし）。これによりローカル予測が他人に依存しません。

**`World::tick` の更新順序（これが唯一の定義）**

1. `tick += 1`、フェーズタイマー −1。
2. 入力確定。人間はスロットの入力キューから 1 件（空なら直前の入力を発射・ジャンプのエッジを消して反復、8 tick 超で無入力）。ボットは `bot::think`。
3. コマンド適用（購入など、到着順）。
4. 生存者ごとに、向き → 移動（Buy 中・設置中・解除中はロック）→ 武器タイマー → 発射成立なら `ShotIntent` を収集。
5. 全 `ShotIntent` を**ティック開始時点の生存状態**に対して解決（ラグ補償履歴を使用）→ ダメージ合算 → 死亡確定。相打ちは成立し、スロット順の有利はありません。
6. ボムの拾得、設置進行、解除進行、爆発タイマー。
7. ノイズとイベントの発行。
8. 勝敗判定（優先順位: **解除 > 爆発 > 全滅 > 時間**）→ フェーズ遷移と経済。
9. 姿勢を履歴リング（16 tick）へ記録。ラグ補償とホストの描画補間で共用します。

### 4.2 移動（`params.move`）

| キー | 値 | キー | 値 |
|---|---|---|---|
| `gravity` | 15.24 m/s² | `jumpSpeed` | 5.75 m/s（頂点 1.085 m） |
| `accel` | 5.5 | `friction` | 5.2 |
| `stopSpeed` | 1.524 m/s | `airAccel` / `airWishCap` | 12 / 0.57 m/s |
| `walkMult` / `crouchMult` | 0.52 / 0.34 | `bhopCap` | 1.1（ジャンプ時に水平速度を 最高速×1.1 へ丸める） |
| `halfWidth` | 0.30 m | `height` 立ち / しゃがみ | 1.80 / 1.35 m |
| `eye` 立ち / しゃがみ | 1.62 / 1.17 m | `crouchTicks` | 8（高さと目線を線形補間） |

```
wish    = 入力方向（yaw で回転、正規化）;  wishSpeed = weapon.moveSpeed × (歩き / しゃがみ / スコープ倍率)
地上:  speed = |v_xz|;  if speed > 0 { control = max(speed, stopSpeed);
                                       v_xz *= max(speed − control·friction·dt, 0) / speed }
       accelerate(wish, wishSpeed, accel)
空中:  accelerate(wish, min(wishSpeed, airWishCap), airAccel);  v_y −= gravity·dt
accelerate(d, s, a): add = s − dot(v_xz, d);  if add > 0 { v_xz += d × min(a·s·dt, add) }
ジャンプ: 接地中かつ jump の立ち上がりエッジのみ（押しっぱなしで連続ジャンプ不可）
衝突:    X → Z → Y の軸ごとに移動し、重なった静的 AABB の面まで戻してその軸の速度を 0（総当たり、広域判定は作らない）
```

**カウンターストレーフは専用処理を作りません**。上式から自然に出ます。ライフルで全速 4.1 m/s から精度閾値（最高速の 34% = 1.394 m/s）を下回るまで、キーを放すだけで **13 tick（203 ms）**、逆キーで **5 tick（78 ms）** です（手計算: 逆キー時は毎 tick `s ← s×0.91875 − 0.352`）。この比をテストで固定します。

### 4.3 プレイヤーの当たり判定

- **頭**: 球。半径 0.16 m、中心は足元 +（現在の高さ − 0.20）。
- **胴**: 垂直カプセル。半径 0.26 m、軸は足元 +0.26 から 足元 +（高さ − 0.42）まで。
- レイ対カプセルは「XZ 平面の円柱の二次方程式 + 高さ範囲チェック + 両端の球」で厳密に解きます。
- 判定順は、まず静的 AABB（スラブ法）で `t_wall`。次に敵の生存者ごとに頭と胴を判定し、**頭の球に当たっていれば頭を優先**します（上端の重なりは頭扱い）。`t_wall` より手前で最も近い 1 人に命中します。
- 壁貫通なし。味方は素通り（味方誤射なし）。

### 4.4 射撃・リコイル・スプレッド

| 武器 | base° | しゃがみ× | move° | air° | recoilV°/発（vCap） | recoilH° | hStart / hFreq | sprayGrow°（cap） | 距離減衰 /10 m | ノイズ m |
|---|---|---|---|---|---|---|---|---|---|---|
| P-9 | 0.35 | 0.8 | 1.6 | 6 | 1.2（3） | 0.3 | 2 / 0.9 | 0.25（4） | 0.90 | 45 |
| Vesper | 0.60 | 0.8 | 1.4 | 5 | 0.45（10） | 0.9 | 6 / 0.6 | 0.08（12） | 0.82 | 45 |
| Halcyon | 0.20 | 0.7 | 5.0 | 8 | 0.85（9） | 1.6 | 6 / 0.55 | 0.06（10） | 0.95 | 60 |
| Longbow | スコープ 0.02 / 非スコープ 4.0 | 0.7 | 6.0 | 10 | 0 | 0 | — | 0 | 1.00 | 80 |

```
n = floor(spray)                                   // 連射内の何発目か（0 始まり）
recoilPitch(n) = recoilV × min(n, vCap)            // 累積で上へ
recoilYaw(n)   = recoilH × sin(hFreq × max(0, n − hStart))   // 上がり切ってから左右に振れる
speedFrac  = clamp((|v_xz| − 0.34·max) / (0.61·max), 0, 1)
spreadDeg  = base × (しゃがみ ? crouchMult : 1) + move × speedFrac + (空中 ? air : 0) + min(spray, cap) × sprayGrow
方向 = angles(yaw + recoilYaw, pitch + recoilPitch) の周りの円錐:
       (u1, u2) = PCG32(hash32(seed, slot, shot_counter));  r = tan(spread)·√u1;  θ = 2π·u2
発射成立時: mag −= 1; shot_counter += 1; spray += 1; fire_cd = interval
回復: 最終発射から (interval + 0.20 s) 経過後、spray を毎秒 12 ずつ減らす（0 まで）
ダメージ: dmg × 減衰^(距離/10m) × (頭 ? HS× : 1)
          装甲 > 0 なら  hp −= round(d × 装甲貫通);  armor −= round((d − hpDmg) × 0.5)
```

- リコイルは**乱数に依存しない `spray` の純関数**です（覚えられるパターン）。乱数はスプレッドだけです。
- 画面の跳ね上がりは view に書かれた `recoil_pitch/yaw × params.view.kickScale(0.5)` を描画側が足すだけで、描画に独自の式は持ちません。
- 単発武器は発射ボタンの立ち上がりエッジのみ。リロードは `R` または弾倉 0 で発射を押したときに始まり、完了ティックで `移動量 = min(弾倉容量 − mag, reserve)`。武器切替でキャンセル（弾は動かない）。切替は 0.25 s。
- Longbow はスコープ（右クリック）で視野角 20°・移動半減。発射で一旦外れ、ボルト操作後に自動で戻ります。

### 4.5 ラグ補償

InputCmd に `view_tick`（クライアントが敵を描画していたサーバーティック）を載せます。ホストは `rewind = clamp(現在tick − view_tick, 0, maxRewindTicks=13)`（約 200 ms）だけ履歴を巻き戻した敵の姿勢で判定します。ソロとボットは `rewind = 0` です。

### 4.6 ラウンド状態機械（`round.rs`）

時間は `buy 8 s`（ソロ初回 3 s）、`live 100 s`、`bomb 40 s`、`roundEnd 4 s`、`matchEnd 8 s`、`plant 3.2 s`、`defuse 6.0 s`。

| 現在 | 条件 | 次 | 副作用 |
|---|---|---|---|
| Buy | タイマー 0、または人間全員が Ready | Live | 移動ロック解除。ボムを ATK の 1 人へ（seed で抽選） |
| Live | 設置完了 | BombPlanted | 設置者 +$300、全員へ通知 |
| Live | DEF 全滅 | RoundEnd（ATK, Elimination） | |
| Live | ATK 全滅 | RoundEnd（DEF, Elimination） | |
| Live | タイマー 0 | RoundEnd（DEF, Time） | 同ティックに設置完了なら BombPlanted を優先 |
| BombPlanted | 解除完了 | RoundEnd（DEF, Defuse） | 解除者 +$300。爆発と同ティックなら解除を優先 |
| BombPlanted | ボムタイマー 0 | RoundEnd（ATK, Explosion） | 半径 14 m 内に線形減衰で最大 200 ダメージ（壁無視） |
| BombPlanted | DEF 全滅 | RoundEnd（ATK, Elimination） | ATK 全滅では終わらない（爆発か解除まで続行） |
| RoundEnd | タイマー 0、勝者が 7 未満 | Buy | 経済処理（1 回だけ）、6 ラウンド後はサイド交代 |
| RoundEnd | タイマー 0、勝者が 7 | MatchEnd | |
| MatchEnd | タイマー 0 | Buy | スコアと資金を初期化して新マッチ |

- 設置前に両チームが同ティックで全滅した場合は DEF の勝ちです。
- **設置**はボム所持者が接地して設置ゾーン内で `use` を連続保持したときだけ進みます。離す、またはゾーン外に出ると進行 0。
- **解除**は DEF がボムから 1.5 m 以内で視線が通り `use` を連続保持したときだけ進みます。解除者は先着 1 人、離すと 0。
- 所持者が死ぬとその場にボムが落ち、ATK が 1 m 以内に入ると拾います。

### 4.7 ノイズ（ミストエコーの源、`params.noise`）

| イベント | 半径 | 発生条件 |
|---|---|---|
| Footstep | 16 m | 速度が 最高速×0.55 を超えて 1.6 m 進むごと。歩き・しゃがみでは発生しない |
| Land | 14 m | 落下速度 3 m/s 超で着地 |
| Shot | 武器表の値 | 発射成立時 |
| ReloadStart | 9 m | リロード開始 |
| PlantStart / DefuseStart | 14 m | 開始時 |
| Planted / Exploded / BombBeep | 全域 | — |

### 4.8 ボット AI（`bot.rs`、最小戦術）

`think(&World, slot) -> InputCmd` の純関数と、スロットごとの小さな `BotMemory` だけです。**不変参照しか受け取らないので、ボットは人間と同じ InputCmd 以外で世界を変えられません**（特権なし）。

| 要素 | 仕様 |
|---|---|
| 知覚 | 8 tick ごと（スロットでずらす）。視野 110°、視線が通る敵のみ。自分へ届く範囲のノイズで「最後に聞いた位置」を更新 |
| 状態 | `Advance(経路)` / `Hold(位置, 向き)` / `Engage(対象)` / `Plant` / `Defuse` / `Reload(遮蔽へ後退)` |
| チーム方針 | ラウンド開始時に ATK は A/B を seed で決定（1 人は Mid 経由）。DEF は A・B・Mid に分散して守備位置で待機。設置後は DEF 全員が奪還へ、ATK はサイトの守備位置へ |
| 交戦 | 反応遅延の後、最大旋回速度で照準を寄せる。誤差が閾値内で発射。**撃つ前に止まる**。ライフルは 3〜6 発のバースト後 0.3 s 休む |
| ボム | 所持者はサイト到達で設置。DEF の最寄りが解除、他は護衛 |
| 購入 | ライフル+アーマー → SMG+アーマー → アーマーのみ、の順で買える最良を選ぶ |
| 難易度 `bots.{easy,normal,hard}` | 反応 450 / 280 / 170 ms、旋回 220 / 360 / 520 °/s、照準誤差 3.5 / 2.0 / 1.0°、頭狙い率 0.10 / 0.25 / 0.45 |

### 4.9 wire フォーマット（little endian、`wire.rs` が唯一の実装）

**InputCmd（16 B）**

| オフセット | 型 | 内容 |
|---|---|---|
| 0 | u32 | `seq` |
| 4 | u16 | `buttons`: bit0 前、1 後、2 左、3 右、4 ジャンプ、5 しゃがみ、6 歩き、7 発射、8 スコープ、9 リロード、10 use |
| 6 / 8 | u16 / i16 | `yaw`（0..65535 = 0..2π）/ `pitch`（±32767 = ±89°） |
| 10 | u8 | `weapon_sel`: 0 なし、1 主武器、2 ピストル、3 ナイフ |
| 11 | u8 | 予約（0） |
| 12 | u32 | `view_tick` |

角度は整数量子化なので範囲外や NaN が構造的に入りません。クライアントも**量子化後の角度で自分の視点を描きます**（予測と権威の一致）。

**Snapshot / View（共通レイアウト）= ヘッダー 32 B + プレイヤー 18 B × N + 本人 44 B（+ View 拡張 20 B）**

```
ヘッダー: 0 type=2 | 1 proto | 2 flags(b0 view, b1 早送り中) | 3 N | 4 u32 tick | 8 u32 ack_seq
          12 phase(0 Buy 1 Live 2 BombPlanted 3 RoundEnd 4 MatchEnd) | 13 round_no | 14 score_atk | 15 score_def
          16 u16 phase_ticks_left | 18 bomb_state(0 所持 1 落下 2 設置済 3 解除済 4 爆発) | 19 bomb_slot(255=なし)
          20 i16×3 bomb_pos_cm | 26 plant_progress | 27 defuse_progress | 28 winner(0/1 ATK/2 DEF)
          29 reason(1 全滅 2 時間 3 爆発 4 解除) | 30 local_slot | 31 epoch
プレイヤー: 0 slot | 1 flags(b0 生存 b1 team b2 しゃがみ b3 接地 b4 リロード中 b5 スコープ b6 ボット b7 ボム所持)
          2 i16×3 pos_cm | 8 u16 yaw | 10 i16 pitch | 12 hp | 13 weapon_id | 14 shot_seq | 15 kills | 16 deaths | 17 予約
本人:     0 f32×3 pos | 12 f32×3 vel | 24 f32 spray | 28 u16 money | 30 armor | 31 crouch_ticks
          32 primary_id(255=なし) | 33 mag_primary | 34 reserve_primary | 35 mag_pistol | 36 reserve_pistol
          37 fire_cd | 38 reload_left | 39 switch_left | 40 u16 shot_counter | 42 u16 prev_buttons
View拡張: 0 f32 recoil_pitch | 4 f32 recoil_yaw | 8 f32 spread_rad | 12 f32 eye_height
          16 noise_level | 17 interact(0 なし 1 設置 2 解除 3 拾う) | 18 spectate_slot | 19 予約
```

本人ブロックは f32 のビット厳密値で、予測の再開点になります。他人は cm 量子化です。最大 276 B。

**Event（12 B レコード）**: `u8 kind | u8 slot_a | u8 slot_b | u8 arg | i16×3 pos_cm | u16 tick_lo`

| 範囲 | kind |
|---|---|
| 公開（1〜31、全員へ） | 1 Shot（pos=着弾点、arg=武器）、4 Kill（arg=武器 \| 0x80 で HS）、5 Footstep、6 Land、7 ReloadStart、8 DryFire、10 PlantStart、12 Planted、13 DefuseStart、14 Defused、15 Exploded、16 BombBeep、17 BombDropped、18 BombPicked、20 PhaseChange、21 RoundEnd |
| 非公開（64〜、当事者 a/b だけへ） | 64 HitBody（arg=dmg）、65 HitHead、66 Purchase、67 BuyDenied（arg=理由） |

**原則: 状態はスナップショットから、瞬間はイベントから**。イベントを取りこぼしてもゲーム状態は壊れません。

---

## 5. Tik-Choco P2P ネットワーキング設計

### 5.1 ノードと部屋

```ts
// net/mistNode.ts（tc-space の mistNode.ts と同じ構造）
const node = new MistNode(nodeId /* sessionStorage 'tc-strike:node-id' */, {
  ...mistSignalingConfig(),     // nostr_auto / relays [] / 25049 / 25050 / 600 / tik-choco-v1 / tik-choco-public-v1
  aoiRange: 1000,               // 全員を常に AOI 内へ（理由は 5.5）
});
await node.init();  await node.joinRoomAsync(roomId);
node.onEvent((type, fromId, payload, room) => { if (room !== roomId) return; /* type で分岐 */ });
```

- `roomId = "tc-strike:v1:" + CODE`。CODE は `crypto.getRandomValues` で作る 5 文字（`ABCDEFGHJKMNPQRSTVWXYZ23456789`）。入力は大文字化して `/^[A-HJKMNP-TV-Z2-9]{5}$/` で検証します。
- 名前空間は Tik-Choco 共通の公開ペアなので、**部屋コードは秘密ではありません**（推測されれば入られる。v1 は許容）。
- 初期化はすべて非同期・非ブロッキングです。失敗時は HUD のチップを「オフライン（ソロ）」にしてゲームは続行します。

### 5.2 パケット一覧

全パケットは `byte0 = 種別`、`byte1 = PROTO(1)`。roomId は必ず指定します。

| 種別 | 方向 | 配送 | 形式 | 最大長 | 内容 |
|---|---|---|---|---|---|
| 0x01 INPUT | C→H | UnreliableOrdered(1) | バイナリ | 4+16×3 | `[type][proto][count≤3][0]` + InputCmd×count（直近 3 件で欠落を補う） |
| 0x02 SNAPSHOT | H→C（個別） | UnreliableOrdered(1) | バイナリ | 256 | §4.9。32 Hz |
| 0x03 EVENTS | H→全員 / 当事者 | Reliable(0) | バイナリ | 4+12×32 | `[type][proto][count][epoch]` + Event×count |
| 0x04 CMD | C→H | Reliable(0) | バイナリ | 4 | `[type][proto][kind][arg]`: 1 Buy（arg: 2〜4 武器 id、10 アーマー）、2 Ready、3 AutoBuy |
| 0x05 CHECKPOINT | H→全員 | Reliable(0) | バイナリ（Rust 定義） | 512 | 各 Buy 開始時のマッチ状態 |
| 0x10 BEACON | H→全員 | Reliable(0) | JSON | 256 | `{epoch, hostSince, tick, humans, max, hash}`。1 Hz と `EVENT_PEER_CONNECTED` 時 |
| 0x11 JOIN | C→H | Reliable(0) | JSON | 256 | `{name(1..16 文字), hash, proto}` |
| 0x12 WELCOME / 0x13 REJECT | H→C | Reliable(0) | JSON | 256 | `{slot, seed, tick}` / `{reason: 'full'\|'version'}` |
| 0x14 ROSTER | H→全員 | Reliable(0) | JSON | 2048 | `{epoch, hostId, players:[{slot, id, name, team, bot}]}` |
| 0x16 LEAVE | 任意 | Reliable(0) | JSON | 16 | `{}` |

- 高頻度で古い値が無価値なものは Unreliable 系、取りこぼせないものは Reliable です。再送で遅れたイベントは、演出系に限り 250 ms 超で破棄します（Kill、RoundEnd、ボム系は必ず処理）。
- 純粋な `Unreliable(2)` は使いません。順序保証つきで受信側の並べ替えが不要になるためです（tick と seq の単調性チェックは残します）。
- 帯域の目安は、ホスト上り最大 9 人 × 32 Hz × 256 B ≈ 74 KB/s、クライアント上り 64 Hz × 52 B ≈ 3.3 KB/s。

### 5.3 入力検証（`protocol.ts` と `wire.rs`）

| 段 | 検証 | 違反時 |
|---|---|---|
| TS 受信口 | `payload instanceof Uint8Array`、長さ ≥ 2、種別が既知、`proto === 1`、種別ごとの最大長 | 破棄 |
| TS 送信者 | クライアントは SNAPSHOT / EVENTS / CHECKPOINT / ROSTER / WELCOME を**現ホストの nodeId からのみ**受理。ホストは INPUT / CMD を**ロスターにある nodeId からのみ**受理 | 破棄 |
| TS スロット | **スロットはパケットから読まず `fromId → slot` の表から引く**（なりすまし不可） | — |
| TS レート | ピアごとのトークンバケット: INPUT 100/s、CMD 10/s、JOIN 2/s、その他 5/s | 破棄 |
| TS JSON | `JSON.parse` を try/catch、キーの型と範囲を手書きで検証、名前は制御文字を除去して 16 文字に切る | 破棄 |
| Rust `push_input` | 長さ = 4+16×count、count ≤ 3、`seq` が消費済みより新しい、予約 = 0、`weapon_sel ≤ 3` | `false` |
| Rust 入力キュー | スロットごとに最大 8 件、**1 tick に 1 件だけ消費**、6 件超で古いものを捨てて 2 件へ | 加速チート不可 |
| Rust `command` | フェーズ、生存、所持金、アイテム id | `false` と BuyDenied イベント |
| Rust `apply_snapshot` | 長さ = 32+18N+44、N ≤ 10、列挙値の範囲、f32 が有限かつマップ境界内、tick が新しい | `false` |

移動は「ボタン → ホストがシミュレート」なので、瞬間移動や速度改変は構造的に不可能です。

### 5.4 ホスト権威・決定・移行

- **権威**: ゲーム状態を変えられるのはホストの `World::tick` だけです。クライアントの自機予測は表示用で、スナップショットで常に上書きされます。ヒットマーカー・ダメージ・キルはホスト確認後のイベントでのみ出ます（ソロでは同ティック）。
- **ホスト決定**: 起動時は自室のホスト。「コードで参加」は入室後 **2.5 秒 BEACON を待ち**、受信すればその相手に JOIN、無ければ自分がホストになります。
- **ホストが 2 人いた場合**: BEACON を比較し、`epoch` が大きい方、次に `hostSince` が古い方、次に `nodeId` が辞書順で小さい方が勝ち。負けた側は自分のマッチを捨ててクライアントになります。
- **参加（憑依）**: JOIN を受けたら、人間が少ないチームの**生存中のボット**を優先してそのスロットを人間に切り替えます（位置・装備・体力・資金を引き継ぐ）。生存ボットが無ければ死亡ボットのスロットで、次ラウンドまで観戦です。満員（ボット無し）は REJECT `full`、`hash` 不一致は REJECT `version`。
- **離脱**: `EVENT_PEER_DISCONNECTED`、LEAVE、または 5 秒無入力でスロットをボットに戻します。
- **クライアント予測**: 未確認の InputCmd を最大 64 件保持します。スナップショットごとに `ack_seq` 以下を捨て、本人ブロックへ巻き戻し、残りを `player::step` で再シミュレートします。誤差 0.02 m 未満は無視、2 m 以上は即スナップ、その間は 100 ms で減衰する表示オフセットで吸収します。
- **他人の補間**: 直近 8 スナップショットを保持し、描画時刻は サーバーティック推定 − 4 tick（62.5 ms）。
- **ホスト移行（ラウンド単位）**
  1. 検知: ホストの `EVENT_PEER_DISCONNECTED`、または 3 秒スナップショットなし。
  2. 新ホスト: 最後の ROSTER で**スロット番号が最小の人間**（全員が同じ答えになる）。2 秒以内にその BEACON が来なければ次点。
  3. 復元: 新ホストは最後の CHECKPOINT から `Game.new(Host)` → `resume()`。スコア、ラウンド番号、各スロットのチーム・資金・装備・K/D を復元し、**現在のラウンドを Buy からやり直します**。`epoch += 1` で ROSTER と BEACON を送信。
  4. 他のクライアントはレプリカを作り直して継続します（スロットは維持、再 JOIN 不要）。表示は「ホストが切断しました。ラウンドをやり直します」。
  - ラウンド途中の状態は移行しません（複雑さに見合わない）。CHECKPOINT が無い場合（最初の Buy より前）は新マッチです。

### 5.5 AOI と `updatePosition`

- 最大 10 人なので `maxConnectionCount`（30）以内で全員が直結できます。AOI による間引きには利得がなく、既定の `aoiRange: 10` のままだと離れたプレイヤーとの接続が落ちうるので `aoiRange: 1000` にします。
- `updatePosition(0, 0, 0, roomId)` を入室直後と 5 秒ごとに送ります（全員同一点）。**実座標は流しません**。位置はスナップショットが唯一の経路で、mistlib の `EVENT_NODE_POSITION_UPDATED` を第二の位置情報源にしないためです。
- NAT で直結できないペアは mistlib のオーバーレイ中継（`hopCount: 2`）に乗り、遅延が増えます。HUD に ping（入力 seq の往復時間から算出、追加パケットなし）を出します。TURN は v1 では設定しません。

---

## 6. WebGPU レンダリング & 視認性・手応え・サウンド・HUD

### 6.1 初期化とフォールバック（`renderer.ts`）

| 段階 | 失敗時の表示 |
|---|---|
| `'gpu' in navigator` | E-GPU-01「この環境は WebGPU に対応していません」。原因候補: WebView2 / Edge が古い、ハードウェアアクセラレーション無効、リモートデスクトップや仮想 GPU |
| `requestAdapter({ powerPreference: 'high-performance' })` が null | E-GPU-02「利用できる GPU アダプターが見つかりません」 |
| `await renderer.init()` が例外、または `backend.isWebGPUBackend !== true` | E-GPU-03 とエラーメッセージ |
| `renderer.onDeviceLost` | 「GPU デバイスが失われました」と再読み込みボタン |

エラー画面のボタンは「再試行」「互換モード（WebGL2）で起動」「診断情報をコピー」の 3 つです。互換モードは `new WebGPURenderer({ forceWebGL: true })` で同じシーンをそのまま描き（追加コードほぼ 0）、HUD に `WebGL2 互換` バッジを常時表示します。自動では切り替えません。

### 6.2 シーンと視認性

- **描画は 2 パス**: ワールド → `clearDepth()` → ビューモデル（別 Scene、別カメラ、視野角 54° 固定）。銃が壁にめり込みません。
- **マップ**: 単位立方体の `InstancedMesh` を遮蔽種別ごとに 1 つ（壁 / high / mid / low / 天面の縁）＋床。合計 6 ドローコール程度です。床は `CanvasTexture` に手続き描画（1 m グリッド、設置ゾーンは `--warn` 色の斜線と大きな A / B）。外部アセット 0。
- **色の規則**

| 対象 | 色 | 霧 |
|---|---|---|
| 背景（壁・箱・床） | 彩度 15% 以下の寒色グレー（明度 35〜70%） | 掛かる（`Fog` near 35 / far 140） |
| 敵 | `--danger` 系 `#e14b52` + 発光 35% | **掛けない**（`fog: false`） |
| 味方 | `--accent` 系 `#2dd4bf` + 発光 35% | 掛けない |
| 設置ゾーン・mid 縁 | `--warn` 系（床と天面のみ、キャラの高さには使わない） | 掛かる |

  - 敵は常に赤、味方は常にティールという**相対色**にし、陣営は形で区別します（ATK は角張った肩、DEF は丸いバイザー）。
  - 色覚設定で敵色を黄 `#ffd400` に切り替えられます。
  - 彩度の高い赤とティールをキャラクター専用に予約するのが視認性の規則です。
- **光源**: `HemisphereLight`（空 `#dfe8f0` / 地 `#4a5560`）+ `DirectionalLight` 1 灯（影 2048、マップ全体を覆う正射影）。影は奥行きの手がかりで、設定で切れます。キャラは発光成分で影の中でも沈みません。
- **キャラクター**: カプセルの胴 + 球の頭 + 箱の銃。**寸法は `params` の当たり判定値をそのまま使います**（見た目 = 判定）。
- **ビューモデル**: 武器ごとに箱 4〜6 個。TS 側のアニメは揺れ（マウス移動への遅れ）、歩行ボブ（振幅 4 mm 以下）、発射キック（後退 3 cm、80 ms で復帰）、リロード、構え（0.25 s）。スコープ中は非表示で、HUD がスコープ枠を描きます。

### 6.3 手応え（照準を壊さない）

| フィードバック | 仕様 | 発生源 |
|---|---|---|
| マズルフラッシュ | 加算スプライト + 点光源 50 ms | 自分は予測で即時、他人は Shot イベント |
| 弾道トレーサー | 細い箱の `InstancedMesh`（64 本プール）、寿命 60 ms、銃口 → 着弾点 | Shot イベント（自分は予測方向で即時） |
| 着弾 | デカール 128 枚のリング + 火花 4 粒。人体命中は敵色の小バースト（流血なし） | Shot / Hit |
| ヒットマーカー | 胴 = 白 ×、120 ms。**HS = `--danger` の大きめ ×**。キル = 太線 + リング | **ホスト確認の Hit / Kill のみ** |
| リコイルキック | 視点の跳ね上がり = `recoil × 0.5`（シミュレーション値） | view |
| 被弾 | 攻撃者方向の赤い弧（0.8 s）+ 100 ms の周辺フラッシュ + 視点 0.5° | Hit（自分が victim） |
| クロスヘア | 十字の隙間が `spread_rad` に連動（止まると締まる。カウンターストレーフの教師役）。設定で固定可 | view |
| ミストエコー | 敵のノイズ地点の床に、半径 0 → 1.2 m へ広がる赤い輪（0.9 s、`depthTest: false` で壁越し）+ レーダーにピン。可聴範囲内のみ。味方はレーダーの小点だけ | 公開イベント |
| NOISE 表示 | 自分が音を出している間、画面下の耳アイコンが `--warn` で点灯 | view `noise_level` |
| ボム | 設置後、LED の明滅と HUD アイコンがビープと同テンポで脈動。**残り秒は数字で出さない**（間に合うかの判断を残す）。解除は進行リング | view / BombBeep |
| 爆発 | 白い球の膨張 + 画面フラッシュ + 0.3 s の揺れ（ラウンド終了後なので照準に影響しない） | Exploded |

ヒットストップ、射撃時の画面揺れ、時間減速は入れません。`prefers-reduced-motion` ではフラッシュを静的表示に、揺れとボブを 0 にします。

### 6.4 サウンド（`audio/sfx.ts`、Web Audio 手続き生成）

構成は `AudioContext` → バス 4 本（`critical` / `world` / `self` / `ui`）→ マスター → `DynamicsCompressor`。同時発音は 16 までです。

| 優先 | 分類 | 音 | 規則 |
|---|---|---|---|
| P0 | 自分に直結する確認音 | HS 命中音、キル確認、被弾、設置/解除/爆発、ラウンド開始/終了 | 絶対に落とさない。鳴っている 150 ms は下位音を −6 dB。通常命中・HS 命中は `world` のみ下げ、自分の銃声は維持 |
| P1 | 敵の情報 | 敵の銃声、敵の足音、ボムのビープ、解除開始音 | 上限時は P2 と P3 を奪う |
| P2 | 自分の動作 | 自分の銃声、リロード、足音（小さめ） | — |
| P3 | 周辺 | 味方の銃声と足音、着弾、UI | 最初に落とす |

- 1 フレームの新規発音は 4 まで。同種が 30 ms 以内なら 1 つにまとめます。
- 定位は `StereoPannerNode` + 距離減衰（自前のゲイン）。`game.los()` が false なら 900 Hz のローパスと −6 dB。
- レシピ（すべてオシレーターとノイズバッファ + エンベロープ）

| 音 | 作り方 |
|---|---|
| 銃声 | 白色ノイズをバンドパス + 180→60 Hz に落ちるサイン。P-9 は 80 ms で明るく、Vesper は 60 ms で高域寄り、Halcyon は 140 ms で重い胴鳴り、Longbow は 300 ms の深い胴鳴り + 600 ms の尾 |
| HS 命中 | 1800 Hz と 2700 Hz のサイン 90 ms + クリック（他の音と帯域が被らない） |
| 胴命中 / キル | 400 Hz の短い打音 50 ms / 880→660 Hz の 2 音 |
| 足音 | ローパスしたノイズ 40 ms + 90 Hz、左右でピッチを交互に |
| リロード | 0%・45%・90% の時点でクリック 3 回 |
| ボム | ビープは 1 kHz 矩形波 60 ms（間隔はシミュレーション由来）、爆発は 1.2 s のノイズをローパス 4 kHz→80 Hz に掃引 + 50 Hz |
| ラウンド | 勝ちは長三和音、負けは短三和音の 3 音 |

### 6.5 HUD（Preact、`tokens.css` は tc-space の dark トークン）

```
┌──────────────────────────────────────────────────────────────────────┐
│ [レーダー 180px]       ATK 3 ●●○ 1:12 ○●● 2 DEF      [キルフィード ×5] │
│  自分・味方・エコー・ボム   （残り10秒以下で --warn）     [部屋 K7Q2T 👥2 42ms]│
│                                                                      │
│                              ＋  ← クロスヘア / ヒットマーカー / 被弾方向の弧 │
│                                                                      │
│                       [E 長押しで設置 ◔]                              │
│ ♥ 87  ▮ 100           [NOISE 👂]                  Halcyon   24 / 90  │
│                                                  [1][2][3]   $2,350  │
└──────────────────────────────────────────────────────────────────────┘
```

- **常時 HUD は `backdrop-filter` を使いません**（WebGPU キャンバス上での毎フレームぼかしは高コスト）。`--glass-2` の半透明単色 + `--border` にします。ぼかし（`--blur`）は購入・設定・スコアボードなどのメニューだけです。
- HP が 25 以下で `--danger`、所持金は Buy 中とラウンド開始 5 秒だけ表示。数値は等幅数字（`font-variant-numeric: tabular-nums`）。
- メニューはキーボード操作可能で `:focus-visible` に `--ring`。エラーと接続状態は `aria-live`。
- **オーバーレイ**: 起動中 / GPU エラー / クリックで開始 / 購入（B）/ スコアボード（Tab 長押し）/ 設定（Esc）/ 致命エラー。

**既定キー**（`KeyboardEvent.code` 基準なので JIS / US を問わない。Esc 以外は再割当可）

| 操作 | 既定 | 操作 | 既定 |
|---|---|---|---|
| 移動 | W A S D | 発射 / スコープ | 左クリック / 右クリック |
| ジャンプ / しゃがみ / 歩き | Space / 左 Ctrl / 左 Shift | リロード / 使う | R / E |
| 主武器 / ピストル / ナイフ | 1 / 2 / 3 | 購入 / おすすめ購入 | B / F |
| 直前の武器 | Q | スコアボード / メニュー | Tab / Esc |
| 準備完了（Buy 中） | Space | 全画面 | F11 |

**設定**（`localStorage['tc-strike:settings:v1']`、読込時に全項目を型チェックして clamp）

| 項目 | 範囲（既定） |
|---|---|
| 感度 | 0.1〜10（2.0）。`回転角 = movementX × 感度 × 0.022°`（一般的な FPS の値を持ち込める） |
| スコープ感度倍率 / Y 反転 | 0.2〜2（1.0）/ オフ |
| 垂直視野角 | 60〜90°（74°） |
| 音量（全体 / 効果音） | 0〜1（0.8 / 1.0） |
| クロスヘア | 色、サイズ、動的（オン） |
| 敵の色 | 赤 / 黄 |
| 影 / 描画スケール | オン / 0.5〜1.0（1.0） |
| ボット難易度 / 名前 | easy・normal・hard（normal）/ 1〜16 文字 |

マウスは `canvas.requestPointerLock({ unadjustedMovement: true })`（OS の加速を無効化）で、拒否されたらオプション無しで再要求します。ロックが外れたら一時停止メニューを出します（ソロでもシミュレーションは止めません。ホスト権威と同じ挙動にするため）。

---

## 7. 不変条件・テスト計画・実装スライス

### 7.1 検証可能な不変条件

| ID | 不変条件 | テスト |
|---|---|---|
| I-01 | `mag` は発射成立ティックにのみ、ちょうど 1 減る。0 では発射されず DryFire のみ | invariants |
| I-02 | 同一プレイヤーの発射ティック差 ≥ `fireIntervalTicks`。単発武器は押しっぱなしで 2 発目が出ない | invariants |
| I-03 | 死亡者の InputCmd と CMD は移動・発射・購入・設置・解除に一切影響しない | invariants |
| I-04 | リロード完了で `mag + reserve` の総和不変。リロード中は発射不可。切替でキャンセルしても弾は動かない | invariants |
| I-05 | `0 ≤ hp ≤ 100`、`0 ≤ armor ≤ 100`、`hp == 0 ⇔ 死亡`。同ティックの相打ちが成立する | invariants |
| I-06 | 同チームへのダメージは常に 0 | invariants |
| I-07 | レイが静的 AABB に先に当たれば命中なし。頭の球に当たれば頭判定 | invariants |
| I-08 | tick 後にプレイヤー AABB は静的 AABB と重ならず境界内。地上の水平速度 ≤ 最高速 × 1.1 + ε | movement |
| I-09 | 逆キーで精度閾値に達する tick 数 ×2 ≤ キーを放すだけの tick 数（ライフルで 5 対 13 ±1） | movement |
| I-10 | ジャンプ頂点 1.085 ± 0.03 m。1.0 m の箱に乗れ、1.4 m の箱には乗れない。押しっぱなしで連続ジャンプしない | movement |
| I-11 | Buy 中は位置不変。購入は Buy 中・生存・`money ≥ price` のみ。`0 ≤ money ≤ 9000` | invariants |
| I-12 | フェーズ遷移は §4.6 の表にあるものだけ | invariants |
| I-13 | 設置は `plantTicks` 連続保持でちょうど完了。1 tick 離すかゾーン外で 0。非所持者とサイト外では進まない。Live の最終 tick に完了すれば BombPlanted | invariants |
| I-14 | 解除は `defuseTicks` ちょうどで完了。爆発と同 tick なら解除勝ち。1.5 m 超で中断。解除者は 1 人 | invariants |
| I-15 | 爆発は設置完了から `bombTicks` ちょうど。ATK 全滅でも BombPlanted は続く | invariants |
| I-16 | **決定性**: 同じ params / map / seed / 入力列なら全 tick の `state_hash` が一致。`view`、`snapshot`、`los`、`checkpoint` を挟んでも不変 | replay |
| I-17 | ラウンド終了ごとにスコア +1 と報酬付与は 1 回だけ。連敗ボーナス上限 $2900。サイド交代で資金 $800・装備初期化。死亡者は装備喪失、生存者は保持 | invariants |
| I-18 | 7 勝で MatchEnd。`score_atk + score_def == 終了ラウンド数` | replay |
| I-19 | 歩きとしゃがみ移動では Footstep が 0 件。走りでは 1.6 m ごとに 1 件 | invariants |
| I-20 | ボット対ボットの 20 マッチ（seed 1..20）が panic なく完走し、どのラウンドも Live + Bomb の合計が 140 s + ε 以内 | replay |
| I-21 | 任意のバイト列に対して `push_input`、`apply_snapshot`、`resume`、`command` は panic せず `false`。正常値は encode → decode で一致 | wire_fuzz |
| I-22 | `rewind ≤ maxRewindTicks`。`rewind = 0` は履歴を使わない判定と一致。巻き戻し判定で過去位置の敵に命中する | invariants |
| I-23 | 全ウェイポイントエッジが歩行可能。全スポーンから両サイトへ到達可能。スポーン同士、および A サイト中心と B サイト中心の間に視線なし。スポーンが AABB と重ならない | map_de_mist |
| I-24 | `layout_json()` と `layout.ts` の定数が一致 | layout.test |
| I-25 | 送信者・種別・サイズ・レートの違反パケットは `protocol.ts` で破棄され、wasm に届かない | protocol.test |
| I-26 | ホスト決定は入力の到着順によらず同じ結果。移行候補は全クライアントで一致 | room.test |
| I-27 | ループバック（ホスト 1 + クライアント 2、seed 付きで欠落 10%・遅延 80 ms・順序入替の擬似通信路）で 10 秒後、入力静止 1 秒でクライアントの自機位置がホストと 0.02 m 以内。クライアントのロールは状態を確定させない | loopback.test |

### 7.2 テストの分離

| 種別 | 対象 | コマンド | 性質 |
|---|---|---|---|
| Rust 単体・不変条件 | ルール全部 | `cargo test -p cs-core` | 決定的、native、数秒 |
| TS 単体 | layout、protocol、room、settings、input | `pnpm test` | 決定的。Node 上で実 wasm を `initSync({ module: readFileSync(...) })` で読み込む |
| TS 結合 | ループバック対戦（実 wasm + 擬似通信路、mistlib 不使用） | `pnpm test`（`loopback.test.ts`） | 決定的 |
| スモーク | 起動 → クリック → 5 秒移動と射撃 → コンソールエラー 0、`backend.isWebGPUBackend` が true、tick が進む | `pnpm smoke`（`pnpm build` 後、Playwright の Edge を画面あり起動） | 非決定的。テスト用に `window.__tcStrike = { tick, backend, phase }` を公開 |
| 画面可読性（人が見る） | 固定視点 6 か所のスクリーンショット（A ロングから敵、B トンネル内の味方と敵、Mid、影の中の敵、購入メニュー、エコー表示）。敵と背景の区別、HUD の読みやすさ、遮蔽 3 種の見分けを確認 | `pnpm smoke -- --shots` | 自動合否にしない |
| P2P 実機 | 2 窓で同じ部屋コード → 憑依 → 1 ラウンド → ホスト窓を閉じて移行 | 手動（スライス 4 のチェックリスト） | 手動 |

### 7.3 環境構築（Windows 11、最初に 1 回）

```powershell
winget install Rustlang.Rustup           # MSVC ツールチェーン（VS 18 の C++ ビルドツールを使用）
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
pnpm install
```

### 7.4 実装スライス（順に委任。各スライスは前のテストを壊さないこと）

**S1. cs-core の決定的シミュレーション（Rust のみ、画面なし）**
- 対象: `Cargo.toml`、`rust-toolchain.toml`、`crates/cs-core/**`（`api.rs`、`replica.rs`、`bot.rs` を除く）、`params/default.json`、`maps/de_mist.json`、`tests/{invariants,movement,map_de_mist,wire_fuzz}.rs`
- 完了条件: I-01〜I-15、I-17、I-19、I-21〜I-23 が緑。`cargo build -p cs-core --target wasm32-unknown-unknown` が通る。
- コマンド: `cargo test -p cs-core`

**S2. 歩いて撃てる（wasm + WebGPU + 入力 + 最小 HUD）**
- 対象: `api.rs`、`package.json`、`vite.config.ts`、`index.html`、`src/main.tsx`、`src/app.tsx`、`src/game/**`、`src/render/**`、`src/ui/tokens.css`、`Hud.tsx`（クロスヘア・弾・HP のみ）、`Menus.tsx`（開始と GPU エラーのみ）、`src/test/{layout,settings,input}.test.ts`
- 完了条件: `pnpm dev` を Edge で開き、クリック後に `de_mist` を移動・ジャンプ・しゃがみ・射撃できる（標的は動かないダミー 3 体）。トレーサー、着弾、リコイル、動的クロスヘアが出る。`navigator.gpu` を消した状態で E-GPU-01 が出て互換モードで起動できる。I-24 が緑。
- コマンド: `pnpm wasm && pnpm test && pnpm build`

**S3. ソロ対ボットが面白い（ボット + ラウンド一周 + 購入 + 音 + 演出 + HUD 完成）**
- 対象: `bot.rs`、`tests/replay.rs`、`src/audio/sfx.ts`、`src/render/fx.ts`（エコー、爆発）、`actors.ts`（ビューモデル、ボム）、`Hud.tsx` と `Menus.tsx` の残り、`session.ts`（早送り、観戦、ヒント）、`scripts/smoke.mjs`
- 完了条件: I-16、I-18、I-20 が緑。起動から 1 クリックで 3v3 が始まり、マッチ終了 → 自動再戦まで手を止めずに回る。§1.3 の時刻表を実機で満たす。§6.3 と §6.4 の全項目が鳴って出る。`pnpm smoke` が緑で、可読性スクリーンショット 6 枚を提出。
- コマンド: `cargo test -p cs-core && pnpm test && pnpm build && pnpm smoke`

**S4. P2P 対戦（mistlib-web）**
- 対象: `replica.rs`、`src/net/**`、`session.ts`（クライアント経路、スナップショット送信）、HUD の部屋チップとスコアボードの ping、`src/test/{protocol,room,loopback}.test.ts`
- 完了条件: I-25〜I-27 が緑。手動チェックリスト:
  1. 2 窓で同じコードを入れると 3 秒以内に憑依する。
  2. クライアント側の移動が即応し、ゴム引きが目立たない。
  3. 互いに撃ってヒットマーカーとキルが一致する。
  4. 購入、設置、解除、ラウンド遷移が一致する。
  5. ホスト窓を閉じると 5 秒以内にラウンドやり直しで継続する。
  6. ネットを切って起動してもソロが遊べる。
- コマンド: `pnpm wasm && cargo test -p cs-core && pnpm test && pnpm dev`（2 窓）

**S5. Tauri 2 パッケージと仕上げ**
- 対象: `src-tauri/**`、`src/game/settings.ts`（全画面: Tauri では `@tauri-apps/api/window` の `getCurrentWindow().setFullscreen()`、ブラウザでは Fullscreen API）、README
- `tauri.conf.json`:
  - `identifier: "local.tc-strike.app"`
  - `build`: `devUrl: "http://localhost:5173"`、`frontendDist: "../dist"`、`beforeDevCommand: "pnpm dev"`、`beforeBuildCommand: "pnpm build"`
  - 窓: 1280×720（最小 960×540）
  - `security.csp: null`
  - capabilities: `core:default` と `core:window:allow-set-fullscreen` のみ
- 完了条件: `pnpm tauri dev` で S3 と S4 のチェックが WebView2 上でも通る（`isWebGPUBackend` が true、pointer lock、音、P2P）。`pnpm tauri build` でインストーラーができる。窓を最小化してもホストのティックが進む（もう 1 窓で確認）。
- コマンド: `pnpm tauri dev`、`pnpm tauri build`

### 7.5 リスクと地雷リスト

| # | 地雷 | 回避 |
|---|---|---|
| M1 | `onRawMessage` と `onEvent` の併用で片方が黙って消える（F3） | `onEvent` のみ使用 |
| M2 | mistlib の版違いで peer 警告、またはピア同士が繋がらない（F1） | `0.7.1` / `0.3.0` を exact pin。版を変えるときは `PROTO` も上げる |
| M3 | Vite の依存事前バンドルが mistlib の wasm パスを壊す | `optimizeDeps.exclude`（F8） |
| M4 | ホストのタブや窓が非表示で rAF が止まり全員が固まる | シミュレーションは Worker のパルス駆動。最小化した WebView2 でパルスが届き続けるかは**未検証**なので S5 の完了条件で実機確認。届かなければ 3 秒でホスト移行が働く |
| M5 | wasm メモリ拡張で `DataView` が切り離されて view が全部 0 になる | `memory.buffer` の同一性を毎フレーム確認（§2.4） |
| M6 | `three` と `three/webgpu` の混在、`renderAsync` の使用、TSL 依存 | `three/webgpu` のみ、`init()` + `render()`、TSL 不使用。版は exact pin |
| M7 | `WebGPURenderer` が黙って WebGL2 に落ち「WebGPU 必須」を満たさない | `isWebGPUBackend` を検査してエラー画面へ（§6.1） |
| M8 | Tauri の Windows オリジン（`http://tauri.localhost`）で `navigator.gpu` が出ない可能性 | まず既定のまま S5 で確認。出なければ窓設定 `useHttpsScheme: true`（**未検証のオプション名**。`$schema` 検証で確認）。変えるとオリジンが変わり保存済み設定が消えるので、リリース前に確定する |
| M9 | WebView2 が GPU ブロックリストでアダプター null を返す | エラー画面と互換モード。`additionalBrowserArgs` は wry の既定引数を上書きするので最後の手段 |
| M10 | pointer lock が Esc で外れる、`unadjustedMovement` 拒否 | 外れたらメニュー表示、オプション無しで再要求 |
| M11 | AudioContext がユーザー操作前は停止状態 | 「クリックで開始」で `resume()` |
| M12 | native テストと wasm で三角関数の結果が違い `state_hash` がずれる | `libm` に統一（§2.4） |
| M13 | native で `JsError` を作ると実行時 panic | wasm-bindgen は `api.rs` に隔離し `cfg(target_arch = "wasm32")` |
| M14 | wasm-pack が初回に wasm-opt を取得しようとして失敗する（プロキシやオフライン） | 失敗したら `Cargo.toml` の `[package.metadata.wasm-pack.profile.release] wasm-opt = false` |
| M15 | `pkg/` が git 管理外なので、`pnpm wasm` 前の `tsc`、`vitest`、`vite` が失敗する | `build` スクリプトに `pnpm wasm` を含め、README に明記 |
| M16 | `sendMessage` の roomId 省略で全ルームへ送信される（F5） | 送信関数を `room.ts` の 1 か所に集約 |
| M17 | 常時 HUD の `backdrop-filter` でフレームレートが落ちる | メニューのみに限定（§6.5） |
| M18 | スナップショットに全員の位置が入るため、改造クライアントは壁越しに見える。CHECKPOINT は全員の資金を含む。`fromId` の真正性は mistlib 依存 | v1 は友人間プレイ前提で許容し、README に明記。対策（視界による間引き、署名）は v2 |
| M19 | TURN なしで一部のペアが直結できない | オーバーレイ中継に任せて ping を表示。参加が 10 秒で成立しなければ「接続できませんでした」 |
| M20 | 手書きマップの座標ミスで通れない、または視線が通りすぎる | I-23 を S1 の最初に書き、落ちたら箱を動かす |
| M21 | ボットの数値次第で最初の 3 分がつまらない、または理不尽になる | `bots.*` と `warmupRounds` を外出し。S3 で §1.3 の時刻表を実測する |

### 7.6 v1 でやらないこと

グレネード、壁貫通、味方誤射、解除キット、延長戦、チャットとボイス、複数マップ、観戦専用枠、リプレイ保存、ランク、チート対策の強化、TURN、モバイル操作。
