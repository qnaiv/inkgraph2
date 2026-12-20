# ステージ地図

`*-MINI.webp` は https://github.com/sendou-ink/assets の `assets/planner-maps/<id>-<SZ|TC|RM|CB|TW>-MINI.png`（コミット 5387ccedfe23ded5a2b53ce8b75def4e9511e9d0）を WebP にしたものです。
id は sendou.ink のステージ id（0〜24、`web/src/scanner_reading.js` の STAGE の並び）、SZ・TC・RM・CB・TW はガチエリア・ガチヤグラ・ガチホコバトル・ガチアサリ・ナワバリバトルです。
元のリポジトリにはライセンスの記載がありません。スプラトゥーンのステージの絵とその権利は任天堂にあります。

作り方は `web/tools/stage_maps_build.py`（WebP にする）と `web/tools/stage_maps_meta.mjs`（升目とリスポーン地点の `meta.json` を元の PNG から求める）を見てください。
