# D147: ステージ地図（sendou-ink/assets の planner-maps の MINI、1920x1080）を、同梱用の WebP にする。
# 使い方: python3 web/tools/stage_maps_build.py <元の MINI を置いたフォルダ> assets/stage-maps
# 元の画像は https://github.com/sendou-ink/assets/tree/main/assets/planner-maps から取る（<id>-<SZ|TC|RM|CB|TW>-MINI.png、id は 0〜24）。
# WebP（画質 82）: 1 枚およそ 65KB。PNG のまま色数を減らすと背景のぼかしに縞が出て、1 枚 250KB を超える。
# 升目とリスポーン地点（meta.json）は、元の PNG から web/tools/stage_maps_meta.mjs で求める（WebP にした後は色が少し変わるため）。
# MCP（node だけで動く）は WebP を読めないので、使うときに同梱の ffmpeg で PNG にして ai-export/maps/ に置く。Pillow が要る。
import os, sys
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
os.makedirs(dst, exist_ok=True)
for f in sorted(os.listdir(src)):
    if not f.endswith('-MINI.png'):
        continue
    Image.open(os.path.join(src, f)).convert('RGB').save(os.path.join(dst, f[:-4] + '.webp'), 'WEBP', quality=82, method=6)
    print(f)
