# scanner-bridge

sendou.ink の Scanner が書いたイベントの tape から試合（ScannerMatch）を組み立て、JSON で出す小さなスクリプト（D142）。

- **ライセンス: GNU AGPL-3.0**（このフォルダの LICENSE）。sendou.ink の checkout の中で動き、Scanner のコード（AGPL-3.0）を読み込むため。
- InkGraph のほかの部分はこのファイルを読み込まない。`desktop/scanner/run.mjs` がこのファイルを `<sendou.ink>/scripts/inkgraph/` に置き、別のプロセスとして起こして、標準出力の JSON を読むだけ。
- 使い方と全体の形は `docs/SCANNER.md`。
