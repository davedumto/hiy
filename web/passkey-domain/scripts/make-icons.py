"""Draws the app icons in public/: the honey cell on the app's dark background. Run: python3 scripts/make-icons.py
icon-192.png, icon-512.png (any), icon-maskable-512.png (the cell sits inside the 80% safe zone), apple-touch-icon.png (180)."""
import math, pathlib
from PIL import Image, ImageDraw

BG, HONEY = (28, 28, 30), (245, 184, 51)
out = pathlib.Path(__file__).resolve().parents[1] / "public"

def cell(size, fill):
    """A flat-top hexagon like the Mark component, `fill` of the square's width."""
    scale = 4  # draw big, shrink for smooth edges
    s = size * scale
    img = Image.new("RGB", (s, s), BG)
    r = s * fill / 2
    cx = cy = s / 2
    pts = [(cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))) for a in range(0, 360, 60)]
    ImageDraw.Draw(img).polygon(pts, fill=HONEY)
    return img.resize((size, size), Image.LANCZOS)

cell(192, 0.62).save(out / "icon-192.png", optimize=True)
cell(512, 0.62).save(out / "icon-512.png", optimize=True)
cell(512, 0.44).save(out / "icon-maskable-512.png", optimize=True)
cell(180, 0.62).save(out / "apple-touch-icon.png", optimize=True)
print("icons written")
