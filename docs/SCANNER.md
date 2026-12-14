# 読み取りを sendou.ink の Scanner に載せ替える（D142・D143）

## ねらい
ルール・ステージ・デス・キル・スペシャル・カウント・持っているチームを読む部分を、sendou.ink の Scanner に任せる。
InkGraph は「録画する・試合ごとに保存する・Claude に渡す（MCP の get_analysis など）」を続ける。

## 形（D143: Scanner のコードを取り込み、試合中にリアルタイムで読む）
```
キャプチャ映像（getUserMedia）── InkGraph の録画（これまでどおり全体を残す）
        │
        ├─ InkGraph の検出（試合の区切り・保存。これまでどおり動く）
        │
        └─ web/src/scanner_live.js ── 0.12 秒以上あけて、Scanner が読みたい時刻のコマだけ ──▶
                 web/public/scanner/worker.js（同梱の Scanner。Web Worker なので画面は止めない）
                                │ 試合を保存したら、そのバトルの区間で試合を組み立てる
                                ▼
                 試合（IndexedDB）の scanner に生の読みを付ける
                                │ web/src/ai_export.js → web/src/scanner_reading.js
                                ▼
                 records.json の scanner_reading（record と同じ形の読み）
                                │
MCP サーバー（get_analysis・get_match・list_matches・get_summary）が、読みのある試合の読み取り項目を差し替える
```
- Scanner のコード: `scanner/vendor/sendou.ink/`（sendou.ink から要る分だけ写したもの。コミットとファイルの一覧は SOURCE.json）。InkGraph 側のつなぎ: `scanner/src/`。
- ビルド: `cd scanner && npm ci && npm run build` で `web/public/scanner/worker.js`（試合中）と `scanner/dist/inkgraph-scanner.mjs`（録画の読み直し）を作る。どちらもリポジトリに入れる（アプリのビルドに Node の追加の準備が要らないように）。`npm run check` で作り直した結果と同じか確かめる（CI）。
- 資料: `web/public/scanner/assets/`（sendou-ink/assets のアイコン・文字・ステージの見本を PNG にしたもの。`npm run assets` で作り直す）。
- 別のソフト（sendou.ink の checkout・Node・pnpm）は要らない。インストール版はそのまま動く。
- ライセンス: InkGraph 全体を AGPL-3.0-or-later にした（`LICENSE`・`NOTICE.md`）。
- 設定: デスクトップ版は最初から有効。ブラウザ版は最初は無効。localStorage の `inkgraph.scanner` を `on`/`off` で切り替える。
- 録画の読み直し: 試合中に読めなかった試合や、入れる前の試合は `desktop` で `node scanner/scan.mjs --recent 5`（`--id`・`--force`・`--dry`）。`ai-export/scanner/<試合ID>.json`（添え書き）を書く。試合中の読みがあればそちらを先に使う。
- 元に戻す: `INKGRAPH_READING=inkgraph`、または `get_analysis` の `reading:"inkgraph"`。人の訂正（get_corrections）は InkGraph の読みに対するものなので差し替えない。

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

## PC の負荷（見積もり）
- この開発環境の CPU 1 コアで、Scanner が読むコマ 1 枚に平均約 120 ミリ秒。読むのは Scanner が「今読みたい」と言ったコマだけで、試合中はおよそ毎秒 4 枚まで（0.12 秒あける）。
- つまり CPU 1 コアの半分ほどを Worker が使う。InkGraph の検出と録画はこれまでどおり動く。重くて間に合わないときは、コマを飛ばして次の読みたい時刻に合わせる（遅れはたまらない）。
- 実際の PC での値は、イベント欄の「🔎 Scanner」の行（1 コマの平均ミリ秒・毎秒の枚数）で分かる。

## 載せ替えで要らなくなる部分（消していない）
- `web/src/core/` の読み取り（カウント・ヤグラ/ホコ/エリアの持ち主・デス・キル・スペシャル・結果画面・ルール/ステージ判定）と、それを調べる道具
- PR #211（カウントの読み・持ち主の判別）の大半
- PR #212（コーチングスキル）がランプ・カウント・通知を自分で読むスクリプト
- 解説動画（PR #210）は record の項目を使うので、そのまま Scanner の読みを使える（holder・lamp_deaths は同じ名前）

## 次の段階（今回は作っていない）
- アプリの画面に Scanner の読みを出す
- 試合の区切りも Scanner に任せ、InkGraph の検出を止める

## 未確認
- Electron（Windows）の中で Worker が動くこと（このリポジトリの CI ではブラウザの Worker を動かしていない）
- 実際の PC での速さと、試合中の読みと録画の読み直しが同じになること
- sendou.ink の見本 2 件（実況の観戦画面、プライベートマッチの履歴）は、取り込み前と同じく一致しない。どちらも InkGraph では使わない画面
