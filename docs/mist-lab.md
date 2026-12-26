# Mist ネットワークデモ

1 つのブラウザの中で、本物の `@tik-choco/mistlib-web` ノードを 2〜6 個動かし、3v3 をプレイさせて計測する仕組みです。外部サーバーは使いません。

| 部分 | 使っているもの |
| --- | --- |
| シミュレーション | peer ごとに独立した `cs_core` WASM。公開対戦と同じ `Room` / `Protocol` |
| ゲームデータ | mistlib 0.7.1 が張る WebRTC DataChannel。模擬の通信路は使わない |
| シグナリング | 署名・暗号化済みの Nostr イベント。ページ内の中継(`in-page-nostr`)か、127.0.0.1 の WebSocket 中継(`loopback-nostr`) |
| 入力 | スクリプト(`mistPilot.ts`)。人間ではない |

mistlib は 1 ページに 1 ノードしか持てないため、追加の peer は同一オリジンの非表示 iframe で動きます。

## 実行

```sh
node scripts/mist-qa.mjs                      # 6 peer、dev サーバー、ページ内シグナリング
node scripts/mist-qa.mjs --peers 3 --build    # peer ページの production ビルド
node scripts/mist-qa.mjs --relay              # 127.0.0.1 の WebSocket 中継
node scripts/mist-qa.mjs --rush               # 復帰直後(直接リンクが未完成)に host を落とす
node scripts/mist-qa.mjs --out result.json    # 生データを保存
node scripts/mist-relay.mjs 7777              # 中継だけを起動(127.0.0.1 のみで待ち受け)
```

QA は 127.0.0.1 以外への HTTP と WebSocket を遮断し、1 件でも試みがあれば失敗します。開始の取り消しと時間切れ、参加、対戦、退室と再参加、host のクラッシュ、host の正常退室(4 peer 以上)を順に確認します。host の交代では、生存者全員の記録が同じ最終 host と epoch を指すことまで確かめます。`--out` の JSON は失敗時にも `error` 付きで残ります。Vite のキャッシュと build は `test-results/` に実行ごとに分けるので、他の dev サーバーや build と同時に動かせます。

## API

```ts
// ラボだけで動かす。peer 0 が host
const lab = await MistLab.start({ peers: 6 })
lab.report()        // 役割、指標、イベント遅延
lab.view(i)         // peer i から見た GameView
lab.crash(i); await lab.leave(i); await lab.rejoin(i)
await lab.settled() // 全員が 1 つの対戦にそろうまで待ち、{ hostId, epoch } を返す
await lab.stop()    // 失敗せず、必ず全 iframe を取り除く

// プレイヤー本人が host になり、ラボの peer を 5 人呼ぶ
publicMist.close()                       // 公開ネットワークを使っていた場合だけ必要
const mist = openLocalMist({ session })
const room = new Room(game, seed, onRoom, mist.network, onFatal)
await room.open(code, { as: 'host' })
const lab = await MistLab.start({ peers: 5, hostId: mist.id, session, code })
// 終了時
await lab.stop(); await room.disconnect(); room.dispose(); mist.close()
```

- `MistLab` の `container` は iframe の置き場所、`pageUrl` は peer ページの場所です。既定の `src/net/mist-peer.html` は `document.baseURI` から解決します。
- `start(options, timeoutMs)` の制限時間(既定 35 秒)は、iframe の読み込み、ノードの起動、入室のすべてを含みます。超えると `TimeoutError`、`options.signal` で取り消すと `AbortError` になり、どちらも後片付けを終えてから返ります。
- `settled()` は host、epoch、名簿(ノード ID、スロット、チーム)を全 peer で比べ、各 peer のシミュレーションとも照合します(`roomAgreement.ts`)。人数だけの一致では通りません。
- production ビルドでは `build.rolldownOptions.input` に `src/net/mist-peer.html` が必要です。dev では設定不要です。
- `Room` は `open()` を呼ぶまで何にも接続しません。`disconnect()` は `offline` に戻り、再び `open()` できます。
- `open(code, { as, hostId })` を使うと 2.5 秒の探索を省けます。省略時の動作は従来どおりです。

## 指標の意味(`Room.metrics()`)

| 項目 | 意味 |
| --- | --- |
| `acquisition` | `open()` から入室、host 発見、WELCOME、プレイ可能までの時間 |
| `ackRttMs` | 入力の送信から、それを確認した snapshot の受信まで。64 Hz の tick と 32 Hz の snapshot 待ちを含む |
| `linkRttMs` | mistlib 自身が測った往復時間 |
| `snapshots` | 適用、拒否、欠落、間隔 |
| `events.queueMs` | host がイベントをまとめるために待たせた時間 |
| `drops` | 受信上限による破棄と、不正または現在の役割では受け付けないメッセージ |
| `payload` | アプリのペイロードだけ。**回線上のバイト数ではない**。broadcast は送信側で 1 回と数える |
| `commands` | client が送った購入と READY、結果が返った購入、返らなかった購入 |
| `recovery` | まだ終わっていない host 交代。`tentative` は「自分が host になったが、全員が付いてきたとは限らない」状態 |
| `migrations` | 確定した host 交代。喪失に気づくまで(`detectMs`)と、最終的な host の下で再開するまで(`recoverMs`)。host では全生存者の入力が届くまで(`convergedMs`)も。途中で取り下げた自分の名乗りは `superseded` に分ける |

`MistLab.report()` の値:

- `convergences` は、開始・クラッシュ・退室・再参加から、全 peer が 1 つの対戦にそろったとラボが確認するまでの時間です。10 ms ごとに確認します。
- `combatEventMs` と `eventMs` は、同じブラウザの共通時計で測った host から client への片道時間です。現在の host と epoch のイベントだけを数えます。host が替わると計測は最初からになり、途中参加者へ送る過去の装備使用は含めません。

## 結果(2026-12-26、1 台の Windows、headless Chromium 159)

同じマシン内の値です。インターネット越しの遅延を示すものではありません。

| | 2 peer | 3 peer, production | 6 peer | 6 peer, relay |
| --- | --- | --- | --- | --- |
| 直接リンク(両端で計数) | 2/2 | 6/6 | 30/30 | 30/30 |
| 戦闘イベント p50 / p95 (ms) | 0.6 / 1.1 | 0.5 / 1.0 | 1.0 / 1.5 | 1.1 / 2.2 |
| 全イベント p95 (ms) | 40.7 | 41.6 | 40.8 | 47.9 |
| 入力 ACK p50 (ms) | 22.8 | 16.8〜17.5 | 15.6〜24.7 | 24.1〜24.4 |
| snapshot 欠落 | 0 | 0 | 0 | 0 |
| プレイ可能まで (s) | 2.4 | 1.9〜2.3 | 1.8〜3.1 | 1.9 |
| 再参加 (s) | 0.34 | 0.34 | 1.98 | 1.99 |
| host クラッシュ、検知 + 復旧の最大 (ms) | 13 | 48 | 65 | 79 |

以前はイベントを 200 ms ごとにまとめて送っていました。現在、発砲・命中・キルなどはその tick で送り、足音など 4 種類だけを最大 50 ms まとめます。

host クラッシュからの復旧は、直接リンクがそろっているかで大きく変わります(6 peer、別の繰り返し計測。改善途中のコードでの回を含む)。

| crash 時の状態 | 回数 | 検知 + 復旧の最大 |
| --- | --- | --- |
| 全ペアが直接接続 | 13 | 0.45 秒(12 回は 0.09 秒以下) |
| 再参加の直後で未完成 | 26 | 約 4 秒 |

この 2 行は、host になった時点で復旧とみなしていた古い計測です。複数の peer が同時に名乗った回では、実際より短く出ることがあります。全員がそろうまでの `convergences` では次のとおりです。

| crash 時の状態 | 回数 | 全員がそろうまで |
| --- | --- | --- |
| 全ペアが直接接続 | 1 | 0.05 秒 |
| 再参加の直後で未完成(最大 4 件を同時実行) | 14 | 0.05〜2.3 秒(続く host の退室では最大 2.8 秒) |

## 制約

- **公開ネットワークは未検証です。** 試験はループバックだけで行いました。
- 再参加した peer が全員と直接つながるまで 1〜3 秒かかります。それまでは他の peer が中継します。その間に host が落ちると、次の host の選出が 2 秒単位で待つことがあります。
- まれに 1 組だけ、15 秒待っても直接つながらないことがあります(繰り返し計測で 39 回中 3 回)。名簿の一致と対戦は中継経由で続きます。
- host が替わるとラウンドは Buy からやり直しです。途中の状態は引き継ぎません。装備の使用回数もそのラウンドの初めに戻ります。
- 名簿とチェックポイントは別々に届きます。攻守交代の瞬間に host が落ちて片方しか届いていない場合は、チェックポイントの陣営に合わせて再開します。チェックポイントが古ければ、直前のラウンドをやり直します。
- チェックポイントから再開できない peer は、理由を表示して部屋を離れます。次の候補が 2 秒後に引き継ぎます。
- 通信が割れて双方に 2 人以上残った場合、自動では合流しません。
- QA はブラウザの mDNS 候補を無効にしています。通常の Chrome ではローカル候補に mDNS を使います。
- `loopback-nostr` / `in-page-nostr` の中継は署名を検証しません。検証と復号は mistlib が行います。

## mistlib 0.7.1 で分かったこと

- 信頼・順序付きの個別送信は、リンク確立中に 1 通失うと受信側が約 8 秒止まります。個別送信には `DELIVERY_RELIABLE_UNORDERED` を使い、重要な状態は 1 秒ごとに再送します。
- 順序なしなので、READY が購入を追い越すことがありました。順序付きに替えると上記の停止を招くため、`Room.sendCommand()` が購入の結果(購入または拒否のイベント)を待ってから次を送ります。2 秒待っても結果がなければ次へ進みます。通信形式は変えていません。
- 同じノード ID で部屋に戻ると、相手に残る古い番号のため約 8 秒待たされます。退室後は新しい ID のノードに替えます。
- 全ノードが同じ座標だと直接リンクがそろいません。ID から決めた固定の「席」を報告します。
- 後から来たノードが相手を見つけるには、中継が接続中の相手の告知を再送する必要があります。
