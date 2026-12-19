"""Generates css/pixel.css from pixel.tpl.css: run  python tools/pixel/gen_pixel.py tools/pixel/pixel.tpl.css css/pixel.css"""
import math, random, urllib.parse, sys

random.seed(7)

def svg(w, h, rects):
    body = ''.join(f'<rect x="{x}" y="{y}" width="{rw}" height="{rh}" fill="{c}"/>' for x, y, rw, rh, c in rects)
    s = f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" shape-rendering="crispEdges">{body}</svg>'
    return 'url("data:image/svg+xml,' + urllib.parse.quote(s, safe=' =:/"-.,') .replace('"', "'") + '")'

def merge_rows(px):
    """px: dict (x,y)->color. Merge horizontal runs into rects."""
    rects = []
    rows = {}
    for (x, y), c in px.items():
        rows.setdefault(y, []).append((x, c))
    for y, items in rows.items():
        items.sort()
        sx, sc, last = None, None, None
        for x, c in items:
            if sx is not None and x == last + 1 and c == sc:
                last = x
                continue
            if sx is not None:
                rects.append((sx, y, last - sx + 1, 1, sc))
            sx, sc, last = x, c, x
        if sx is not None:
            rects.append((sx, y, last - sx + 1, 1, sc))
    return rects

# ---- moon (16x16)
moon = {}
for y in range(16):
    for x in range(16):
        d = math.hypot(x - 7.5, y - 7.5)
        if d <= 7.4:
            c = '#f6e7b0'
            if d > 6.2 and (x + y) > 15: c = '#d9c48a'
            moon[(x, y)] = c
for cx, cy in [(5, 5), (9, 9), (10, 4), (6, 10)]:
    moon[(cx, cy)] = '#d9c48a'
moon[(5, 6)] = '#d9c48a'; moon[(9, 10)] = '#d9c48a'
MOON = svg(16, 16, merge_rows(moon))

# ---- hills + treeline + castle (tile 160 x 56)
W, H = 160, 56
px = {}
def hill(color, base, amp, freq, phase):
    for x in range(W):
        top = int(base - amp * (0.5 + 0.5 * math.sin(2 * math.pi * (x / W) * freq + phase)))
        for y in range(top, H):
            px[(x, y)] = color
hill('#2b2160', 30, 12, 2, 0.6)
hill('#211a4b', 40, 8, 3, 2.2)
# pines in front
def pine(x0, h, color):
    for i in range(h):
        half = max(0, (i * 2) // 3)
        y = H - 8 - h + i
        for x in range(x0 - half // 2 - 0, x0 + half // 2 + 1):
            if 0 <= x < W: px[(x, y)] = color
    for y in range(H - 8, H):
        px[(x0, y)] = color
for x0 in [4, 11, 17, 26, 33, 70, 78, 84, 93, 101, 108, 132, 140, 147, 155]:
    pine(x0, random.randint(9, 15), '#160f30')
# castle on the right-middle hill
cx = 44
for x in range(cx, cx + 22):
    for y in range(36, H):
        px[(x, y)] = '#160f30'
for tx in (cx, cx + 17):  # towers
    for x in range(tx, tx + 5):
        for y in range(26, 36):
            px[(x, y)] = '#160f30'
    for x in range(tx, tx + 5, 2):
        px[(x, 25)] = '#160f30'
for x in range(cx + 8, cx + 14):  # keep
    for y in range(22, 36):
        px[(x, y)] = '#160f30'
for x in range(cx + 8, cx + 14, 2):
    px[(x, 21)] = '#160f30'
px[(cx + 10, 19)] = '#160f30'; px[(cx + 10, 20)] = '#160f30'; px[(cx + 11, 19)] = '#e86a5a'  # flag
for wx, wy in [(cx + 2, 29), (cx + 19, 30), (cx + 10, 26), (cx + 10, 40), (cx + 5, 42), (cx + 16, 42)]:
    px[(wx, wy)] = '#f2c14e'
for x in range(cx + 9, cx + 13):  # gate
    for y in range(48, H): px[(x, y)] = '#0c0820'
for x in range(W):
    for y in range(H - 4, H):
        px[(x, y)] = '#120c28'
def merge_cols(px):
    t = merge_rows({(y, x): c for (x, y), c in px.items()})
    return [(y, x, h, w, c) for x, y, w, h, c in t]
HILLS = svg(W, H, merge_cols(px))

# ---- cloud (30 x 9)
cloud = {}
shape = [
    '..........######..............',
    '.......############...........',
    '.....################..####...',
    '...####################.######',
    '.#############################',
    '##############################',
    '.############################.',
    '...######################.....',
]
for y, row in enumerate(shape):
    for x, ch in enumerate(row):
        if ch == '#': cloud[(x, y)] = '#b9a7ec' if y < 3 else '#8e7cc9'
CLOUD = svg(30, 8, merge_rows(cloud))

# ---- star fields (box-shadow, 3px "pixels")
def field(n, w, h, colors, size=3):
    out = []
    for _ in range(n):
        x = random.randrange(0, w // size) * size
        y = random.randrange(0, h // size) * size
        out.append(f'{x}px {y}px {random.choice(colors)}')
    return ', '.join(out)
STARS_A = field(45, 1400, 560, ['#fff6d5', '#cfe3ff', '#ffffff'])
STARS_B = field(30, 1400, 560, ['#ffe9a8', '#a9c8ff'])
FLIES_A = field(9, 420, 260, ['#ffe97a', '#d6ff8a'])
FLIES_B = field(7, 420, 260, ['#ffe97a', '#9dffd0'])

out = {
    'MOON': MOON, 'HILLS': HILLS, 'CLOUD': CLOUD,
    'STARS_A': STARS_A, 'STARS_B': STARS_B, 'FLIES_A': FLIES_A, 'FLIES_B': FLIES_B,
}
tpl = open(sys.argv[1], encoding='utf-8').read()
for k, v in out.items():
    tpl = tpl.replace('{{' + k + '}}', v)
open(sys.argv[2], 'w', encoding='utf-8').write(tpl)
print('ok', {k: len(v) for k, v in out.items()})
