# NOTICE

InkGraph (https://github.com/qnaiv/inkgraph2) is licensed under the GNU Affero General Public License v3.0 or later (see `LICENSE`).

## sendou.ink Scanner

InkGraph includes a copy of the Scanner from sendou.ink (https://github.com/sendou-ink/sendou.ink),
Copyright (c) the sendou.ink contributors, licensed under the GNU Affero General Public License v3.0.

- Copied source: `scanner/vendor/sendou.ink/` (the commit and the file list are in `scanner/vendor/sendou.ink/SOURCE.json`).
- InkGraph's own glue code around it: `scanner/src/`.
- Built files: `web/public/scanner/worker.js` and `scanner/dist/inkgraph-scanner.mjs`, made by `scanner/build.mjs`.

The full corresponding source of every build of InkGraph is this repository at the commit the build was made from.

## sendou.ink assets

`web/public/scanner/assets/` holds images converted to PNG from https://github.com/sendou-ink/assets
(the commit is in `web/public/scanner/assets/SOURCE.json`): weapon, sub, special, ability and mode icons, and the
Scanner's glyph and stage-signature atlases. That repository does not state a license. Splatoon names and icons belong to Nintendo.

`assets/stage-maps/` holds the stage maps from https://github.com/sendou-ink/assets (`assets/planner-maps/*-MINI.png`, the commit is in
`assets/stage-maps/SOURCE.md`), converted to WebP, with grid and spawn data worked out from them (`assets/stage-maps/meta.json`).
They are shown in InkGraph's movement view and used by its MCP server. That repository does not state a license. Splatoon stage art belongs to Nintendo.
