# 読み取りを sendou.ink の Scanner に載せ替える（D142）

## ねらい
録画からルール・ステージ・デス・キル・スペシャル・カウント・持っているチームを読む部分を、sendou.ink の Scanner に任せる。
InkGraph は「録画する・試合ごとに保存する・Claude に渡す（MCP の get_analysis など）」を続ける。

## 形
```
InkGraph（録画・保存） ──録画ファイル──▶ desktop/scanner/scan.mjs
                                            │ 1) pnpm scanner:scan-vod <録画> --tape …   （PC の sendou.ink の checkout で）
                                            │ 2) pnpm exec vite-node scripts/inkgraph/tape-to-matches.ts <tape>（scanner-bridge/）
                                            ▼
                                  ScannerMatch（Scanner が組み立てた試合）
                                            │ web/src/scanner_reading.js（変換。Scanner のコードは含まない）
                                            ▼
                     ai-export/scanner/<試合ID>.json（読みの添え書き）
                                            │
MCP サーバー（get_analysis・get_match・list_matches・get_summary）が、添え書きのある試合だけ読み取りの項目を差し替える
```
- Scanner は **別のプログラム** として動かす。Scanner（AGPL-3.0）のコードは InkGraph に入れない。
- `scanner-bridge/` だけは sendou.ink の中で動き、Scanner のコードを読み込むので AGPL-3.0（そのフォルダの LICENSE）。InkGraph のほかの部分はこれを読み込まない（別のプロセスとして起こし、出力の JSON を読むだけ）。
- 添え書きは試合ごとのファイル。消せば InkGraph の読みに戻る。`INKGRAPH_READING=inkgraph` でも戻る。`get_analysis` は `reading:"inkgraph"` で元の読みを返す。
- 人の訂正（get_corrections）は InkGraph の読みに対するものなので、差し替えない。

## 差し替える項目（record と同じ名前・同じ単位）
| 項目 | Scanner のどこから |
|---|---|
| rule / stage / match_type | MapStart・結果画面（`mode`・`stage`・`lobby`）。SERIES＝バンカラ（チャレンジ）、OPEN＝オープン、CHALLENGE＝イベントマッチ |
| result・ka・deaths_result・specials_result・weapon | 結果画面の自分の行（`pov`）。勝ちは `winner` |
| deaths | 自分のイカランプがやられた状態になった時刻（結果画面が無い試合は「復活まで」の画面の時刻） |
| death_ctx | 直前（0.5 秒前）の生存人数、局面（カウントと持っているチーム）、タグ（analysis.js と同じ決まり）、**倒した相手のブキと名前**（復活までの画面） |
| kills | キルログの自分の「たおした!」 |
| special | 自分のランプが光っていた区間。回数（activated）は結果画面の数。区間ごとの終わり方は special_intervals |
| count_series | [バトル開始からの秒, 自チームの進んだ量, 相手の進んだ量(, 1＝片方を読めずつないだ)]。進んだ量＝100−のこり |
| holder | [開始秒, 終了秒, own/enemy/none]（ヤグラ・ホコ・エリア）。Scanner の `control` |
| lamp_deaths | 味方（自分以外）・相手がやられた時刻 [秒, 結果画面の並びの位置, 名前] |
| players | 8 人の名前・ブキ・塗り・K+A・デス・スペシャル（自チームか、自分か） |

時刻はすべて「バトル開始からの秒」。バトル開始は Scanner が読んだ試合時計（のこり時間）から求め、InkGraph が見た開始との差を `diag.scanner.inkgraph_battle_start_diff` に出す。

## PC での準備（まだしていない。入れる前にユーザーに確認する）
1. Node（sendou.ink が求める版）と pnpm 11（sendou.ink の `packageManager`）
2. sendou.ink を clone して `pnpm install`
3. ffmpeg は InkGraph のもの（config.json の ffmpeg）を PATH の先頭に足して使う
4. 読む: リポジトリの `desktop` で `node scanner/scan.mjs --sendou <sendou.ink のフォルダ> --recent 5`
   - `--id <試合ID>` で 1 試合、`--force` で読み直し、`--dry` で読む予定の試合を並べるだけ
   - 録画も読みも PC の外へは送らない

## 載せ替えで要らなくなる部分（消していない）
- `web/src/core/` の読み取り（カウント・ヤグラ/ホコ/エリアの持ち主・デス・キル・スペシャル・結果画面・ルール/ステージ判定）と、それを調べる道具（回帰テスト・正解データ・要修正パックの検出の訂正）
- PR #211（カウントの読み・持ち主の判別）の大半
- PR #212（コーチングスキル）がランプ・カウント・通知を自分で読むスクリプト
- 解説動画（PR #210）は record の項目を使うので、そのまま Scanner の読みを使える（holder・lamp_deaths は同じ名前）

## 次の段階（今回は作っていない）
- アプリの画面に Scanner の読みを出す・保存したら自動で読む
- 試合中の InkGraph の検出を止め、録画だけにする（試合の区切りも Scanner に任せる）

## 未確認
- PC での読み取りの速さ（CPU で 1 試合に何分か）
- InkGraph の録画（解像度・コーデック）で Scanner がちゃんと読めるか
- ランプで「光ったまま、やられた」に見えた区間のうち、本当に使わずにやられたものはどれか（sendou.ink の見本では、結果画面のスペシャル数とランプの発動数が合わない試合がある。回数は結果画面を使う）
- 12-14 に録画で目視確認した 101 か所との突き合わせ
- サイド・オーダーの「オーダー〇〇 レプリカ」11 種は docs/knowledge/weapons.md に名前ごとの行が無い（Scanner の表記のまま出す）
