---
name: explain-video
description: スプラトゥーン3の録画から、学びのある試合を選んでずんだもんの解説動画（mp4）を作る。「解説作って」「解説動画」「学びのありそうな試合」と言われたとき、作った解説動画への感想・指摘をもらったときに使う。
---

# 解説動画を作る

InkGraph の MCP（desktop/mcp/server.mjs）で、試合選び → 台本 → mp4 → 感想を聞いて直す、までを回す。
台本の細かい決まりは `get_explain_package` の `script_guide` と、docs/DECISIONS.md の D117〜。ここは流れだけ。

## 流れ

1. **試合を選ぶ**: `list_explain_candidates`。学びが大きい（試合が大きく動いた・逆転された・人数有利を活かせなかった）ものを選ぶ。基本 1 本。
2. **素材を読む**: `get_explain_package`。`knowledge.lessons`（これまでの間違い）と `knowledge.priority`（指摘の優先の段）を先に読む。
3. **自分のブキを確かめる**: 試合開始の画面・結果画面・自分のイカランプなどで見て、`get_reference` の `weapon_dict` で射程・塗り・役割を引く。指摘はこの役割に合うものだけ（D131）。
4. **試合全体を見る（マクロ）**: `get_frames` で 15〜20 秒おきに `zoom: count` を見て、どの時間帯にカウント差がついたか・リードが入れ替わったかを決める。その時間帯に何が起きていたかを見る。
5. **優先の段の順に確かめる**: docs/knowledge/advice-priority.md の段 1 から順に「できていたか」を映像で確かめ、できていなかった一番上の段を `macro.point` にする（`tier`・`skipped`）。どの段も問題が無いときだけ、場面ごとの細かい指摘にする（D130・D131）。
6. **場面を映像で確かめる**: 場面ごとのコマと `get_frames` の zoom で、自分のデス・キル・スペシャル、どちらのチームが目標を持っているか（D122〜D129）を決めて `checks` に書く。
7. **指摘の前にその後を見る**: 指摘する行動を、そのあと自分がすでにしていなかったか（きっかけのあと 5 秒以上）を見て `followup` に書く。していたら指摘しない（D130）。
8. **これまでの解説と比べる**: `get_explain_package` の `knowledge.history`（前の解説で言ったこと）を読む。`macro.point` が前にも言った指摘なら `novelty.repeats` に入れ、その話はひとことで流す。代わりに「加えてこうしてもいいかも」という、まだ言ったことのない気づきを 1 つ映像で確かめて `novelty.new`・`new_from` に書く（毎回 1 つ必須）。前に言ったことが今回できていた場面があれば `novelty.improved` に書いて先に褒める（無ければ `improved_none`）（D136）。
9. **保存して動画にする**: `save_explain_script`（決まりに合わなければ理由つきで保存されないので、直して保存し直す）→ `make_explain_video`。できた mp4 の字幕と映像が合っているかを数コマ抜き出して確かめる。
10. **渡して感想を聞く**: 動画の場所（D:\splatoon\解説、ドライブ「InkGraph解説」）と、選んだ理由・macro の指摘を短く伝え、**毎回**「的外れな指摘・事実の間違い・分かりにくいところは無かったか」を聞く。

## 感想をもらったら

1. 指摘を映像で確かめる（ユーザーが正しいとは限らないが、映像で確かめるまでは自分の台本を正としない）。
2. **なぜ間違えたか** を決める（見ていなかった場所・照らし合わせなかった記録・資料に無かった知識）。
3. docs/knowledge/explain-lessons.md に 1 行（間違い・なぜ・決まり）、docs/DECISIONS.md に D 番号。
4. 足りなかった知識は資料に足す（足し先は docs/knowledge/README.md の「資料を育てる」）。新しい観点・勝ち方のコツは turning-points.md と advice-priority.md の段に入れる。
5. 決まりで防げるものは `normalizeScript`（desktop/mcp/explain_video.mjs）で保存時に止め、desktop/mcp/server_check.mjs にテストを足す。
6. 直した決まりで作り直し、何を変えたかを伝えて、もう一度感想を聞く。

## 守ること

- 録画やユーザーのファイルは消さない。ドライブの共有設定は変えない。
- ステージ名・ブキ名・数値は記憶で書かず、`get_reference` で引く（CLAUDE.md）。
