"""Draws public/og.png (1200x630), the picture a link preview shows. Run: python3 scripts/make-og-image.py
Colours are the Mac app's tokens (colors.json) and its honey accent. Text is the landing headline from shared/copy/en.json."""
import json, math, pathlib
from PIL import Image, ImageDraw, ImageFont

root = pathlib.Path(__file__).resolve().parents[3]
copy = json.loads((root / "shared/copy/en.json").read_text())
BG, TEXT, SECOND, HONEY = (28, 28, 30), (242, 242, 247), (174, 174, 178), (245, 184, 51)
W, H = 1200, 630
img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img)

def font(size, weight="Bold"):
    for path in ("/System/Library/Fonts/SFNS.ttf", "/System/Library/Fonts/Helvetica.ttc", "/Library/Fonts/Arial.ttf"):
        try:
            f = ImageFont.truetype(path, size)
            try:
                f.set_variation_by_name(weight)
            except Exception:
                pass
            return f
        except OSError:
            continue
    return ImageFont.load_default()

def wrap(text, f, width):
    lines, line = [], ""
    for word in text.split():
        trial = (line + " " + word).strip()
        if d.textlength(trial, font=f) <= width:
            line = trial
        else:
            lines.append(line)
            line = word
    return lines + [line]

d.text((72, 64), "Hiy", font=font(72, "Heavy"), fill=TEXT)
head = font(58, "Bold")
y = 170
for line in wrap(copy["web.landing.hero.title"], head, 640):
    d.text((72, y), line, font=head, fill=TEXT)
    y += 72
d.text((72, y + 16), copy["web.landing.hero.subtitle"], font=font(54, "Bold"), fill=HONEY)

# a small honeycomb on the right: seven hexagons, all filled
r = 62
cx0, cy0 = 930, 330
centres = [(0, 0)] + [(math.sqrt(3) * r * math.cos(math.radians(a)), math.sqrt(3) * r * math.sin(math.radians(a))) for a in range(0, 360, 60)]
for cx, cy in centres:
    pts = [(cx0 + cx + (r - 5) * math.cos(math.radians(30 + 60 * k)), cy0 + cy + (r - 5) * math.sin(math.radians(30 + 60 * k))) for k in range(6)]
    d.polygon(pts, fill=HONEY)
d.text((72, H - 64), copy["web.landing.footer.testnet"], font=font(28, "Regular"), fill=SECOND)
out = root / "web/passkey-domain/public/og.png"
img.save(out, optimize=True)
print(out, out.stat().st_size, "bytes")
