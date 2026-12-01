"""crop.py OUT.png name:x,y,w,h[:label] ...  -> crops from out/<name>.png laid out side by side"""
import sys
from PIL import Image, ImageDraw, ImageFont
out, specs = sys.argv[1], sys.argv[2:]
font = ImageFont.truetype("/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf", 15)
tiles = []
for sp in specs:
    name, box, *lab = sp.split(":")
    x, y, w, h = map(int, box.split(","))
    tiles.append((lab[0] if lab else name, Image.open(f"out/{name}.png").convert("RGB").crop((x, y, x + w, y + h))))
W = sum(t.width for _, t in tiles) + 8 * (len(tiles) - 1); H = max(t.height for _, t in tiles) + 24
sheet = Image.new("RGB", (W, H), (40, 40, 40)); d = ImageDraw.Draw(sheet); x = 0
for lab, t in tiles:
    d.text((x + 4, 3), lab, fill=(255, 220, 150), font=font); sheet.paste(t, (x, 24)); x += t.width + 8
sheet.save(out); print(out, sheet.size)
