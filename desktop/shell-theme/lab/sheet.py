"""Stack the top strip of several lab screenshots into one labelled sheet.
usage: sheet.py OUT.png HEIGHT name1 name2 ...   (names are files in out/ without .png)"""
import sys
from PIL import Image, ImageDraw, ImageFont
out, h, names = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
font = ImageFont.truetype("/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf", 15) if __import__("os").path.exists("/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf") else ImageFont.load_default()
rows = []
for n in names:
    im = Image.open(f"out/{n}.png").convert("RGB")
    rows.append((n, im.crop((0, 0, im.width, h))))
W = rows[0][1].width; lab = 22
sheet = Image.new("RGB", (W, (h + lab) * len(rows)), (40, 40, 40))
d = ImageDraw.Draw(sheet)
for i, (n, strip) in enumerate(rows):
    y = i * (h + lab)
    d.text((6, y + 2), n, fill=(255, 220, 150), font=font)
    sheet.paste(strip, (0, y + lab))
sheet.save(out)
print(out, sheet.size)
