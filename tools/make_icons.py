"""Draws Folio's app icons (run: python tools/make_icons.py)."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
OUT.mkdir(exist_ok=True)

BG = (0, 46, 102)        # navy #002E66 (triad base)
RIBBON = (210, 86, 31)   # orange #D2561F (triad red-orange point)
PAGE = (247, 241, 230)   # paper
INK = (43, 38, 32)
LINE = (190, 178, 160)


def draw(size, safe=1.0, rounded=False):
    S = size * 4  # supersample for smooth edges
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rounded:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=BG)
    else:
        d.rectangle([0, 0, S, S], fill=BG)

    k = safe
    cx, cy = S / 2, S / 2
    pw, ph = S * 0.50 * k, S * 0.64 * k
    x0, y0 = cx - pw / 2, cy - ph / 2 + S * 0.01 * k
    # soft shadow
    d.rounded_rectangle([x0 + S * 0.018 * k, y0 + S * 0.026 * k, x0 + pw + S * 0.018 * k, y0 + ph + S * 0.026 * k],
                        radius=int(S * 0.03 * k), fill=(0, 26, 60))
    d.rounded_rectangle([x0, y0, x0 + pw, y0 + ph], radius=int(S * 0.03 * k), fill=PAGE)
    # text lines
    lx0 = x0 + pw * 0.16
    lx1 = x0 + pw * 0.84
    lh = ph * 0.08
    y = y0 + ph * 0.40
    widths = [1.0, 1.0, 0.92, 1.0, 0.6]
    for i, w in enumerate(widths):
        d.rounded_rectangle([lx0, y, lx0 + (lx1 - lx0) * w, y + lh * 0.42], radius=int(lh * 0.21), fill=LINE)
        y += lh * 1.25
    # title bar (heading)
    d.rounded_rectangle([lx0, y0 + ph * 0.13, lx0 + (lx1 - lx0) * 0.55, y0 + ph * 0.13 + lh * 0.62], radius=int(lh * 0.3), fill=BG)
    # ribbon
    rw = pw * 0.15
    rx = x0 + pw * 0.70
    ry0 = y0 - S * 0.0
    ry1 = y0 + ph * 0.30
    d.polygon([(rx, ry0), (rx + rw, ry0), (rx + rw, ry1), (rx + rw / 2, ry1 - rw * 0.55), (rx, ry1)], fill=RIBBON)
    return im.resize((size, size), Image.LANCZOS)


draw(512).save(OUT / "icon-512.png")
draw(192).save(OUT / "icon-192.png")
draw(512, safe=0.78).save(OUT / "icon-maskable-512.png")
draw(180).convert("RGB").save(OUT / "apple-touch-icon.png")
draw(32, rounded=True).save(OUT / "favicon-32.png")
print("icons written to", OUT)
