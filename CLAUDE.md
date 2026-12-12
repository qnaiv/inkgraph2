# InkGraph で Claude が守ること

対象はスプラトゥーン3 だけ。初代・2 のステージ名・ブキ名・仕様を混ぜない。

## ステージ・ブキ・ルールの情報
- ステージ名・ブキ名・ステージ別の数値（ヤグラのカンモン、エリアの数など）・ブキのサブ/スペシャルは、記憶で書かない。必ず次の資料から引く。
  - 名前の正しい一覧: `docs/SPLATOON3_REFERENCE.md`
  - 全ステージ × 各ルール: `docs/knowledge/stages.md`
  - 全メインブキとサブ・スペシャル: `docs/knowledge/weapons.md`
  - ルールの仕様・流れが変わる観点・自動判定: `docs/knowledge/`（入口は `README.md`）
- 「一部のステージだけの表」を作らない。表を作るときは資料の全件を並べ、分からない値は「未確認」と書いて残す。
- 資料に無い値を足すときは、出典（公式・Inkipedia など）を資料の出典欄に書く。

## 開発のとき
- ステージ・ブキの一覧（`web/src/stage_lib.js`、`web/src/core/weapons.js`）や上の資料を変えたら、`node web/tools/check_names.mjs` を通す（CI の Names check でも走る）。
- 新しいステージ・ブキが出たら、REFERENCE → stages.md / weapons.md → コードの順に足し、check_names を通す。
- 決めたことは `docs/DECISIONS.md` に D 番号で残す。

## 分析・解説のとき（MCP）
- ステージやブキの情報が要るときは、MCP の `get_reference` を使う。`name` を渡して、要る行だけを取る（トークンの節約）。
- 資料に無いこと・未確認の値は、断定しない。
