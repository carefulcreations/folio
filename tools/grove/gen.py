"""Draws the home-screen scenery as small SVG files in img/grove/.
Run from the repo root:  python tools/grove/gen.py
All art is original and generated here (seeded, so the output is stable)."""
import math, os, random

OUT = os.path.join('img', 'grove')
os.makedirs(OUT, exist_ok=True)
R = random.Random(11)

def save(name, w, h, body, extra=''):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"{extra}>{body}</svg>'
    with open(os.path.join(OUT, name), 'w', encoding='utf-8') as f:
        f.write(svg)
    print(name, len(svg))

UNIT = '<defs><path id="l" d="M0 0C5-8 15-7 20 0C15 7 5 8 0 0Z"/></defs>'

def uleaf(x, y, length, angle, fill):
    """A leaf from the shared shape (20 units long), scaled: keeps big scenes small."""
    return f'<use href="#l" fill="{fill}" transform="translate({x:.0f} {y:.0f}) rotate({angle:.0f}) scale({length/20:.2f})"/>'

def leaf(x, y, length, width, angle, fill, vein=None):
    """A pointed leaf with a midrib, base at (x, y)."""
    l, w = length, width
    d = f'M0 0 C {l*.25:.1f} {-w:.1f} {l*.75:.1f} {-w*.9:.1f} {l:.1f} 0 C {l*.75:.1f} {w*.9:.1f} {l*.25:.1f} {w:.1f} 0 0Z'
    s = f'<g transform="translate({x:.1f} {y:.1f}) rotate({angle:.1f})"><path d="{d}" fill="{fill}"/>'
    if vein:
        s += f'<path d="M1 0 L{l*.92:.1f} 0" stroke="{vein}" stroke-width=".7" fill="none"/>'
    return s + '</g>'

# ---------------------------------------------------------------- canopy (tiles horizontally)
def canopy():
    W, H = 640, 250
    layers = [('#1d3a24', 0, 120, 0.9), ('#28502e', 0, 150, 1.0), ('#356838', 10, 175, 1.05), ('#4b8445', 20, 190, 1.1)]
    body = []
    # soft mass behind the leaves
    body.append(f'<path d="M0 0H{W}V95 ' + ' '.join(
        f'Q{x+20} {110 + R.randint(-14, 30)} {x+40} {95 + R.randint(-10, 18)}' for x in range(W - 40, -1, -40)) + 'Z" fill="#14281a"/>')
    for color, y0, y1, scale in layers:
        for _ in range(120):
            x = R.uniform(-20, W + 20)
            depth = R.random()
            y = y0 + (y1 - y0) * (depth ** 1.6) * R.uniform(.55, 1)
            ln = R.uniform(16, 30) * scale
            body.append(uleaf(x, y, ln, R.uniform(40, 140), color))
    # sunlit leaves and dew on the lowest layer
    for _ in range(46):
        x, y = R.uniform(0, W), R.uniform(130, 205)
        ln = R.uniform(15, 24)
        body.append(leaf(x, y, ln, ln * .38, R.uniform(50, 130), R.choice(['#6aa452', '#7fb65a', '#5d9a4a']), 'rgba(30,60,20,.35)'))
    for _ in range(22):
        x, y = R.uniform(0, W), R.uniform(150, 215)
        r = R.uniform(1.2, 2.2)
        body.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r:.1f}" fill="rgba(220,245,255,.75)"/><circle cx="{x-r*.35:.1f}" cy="{y-r*.35:.1f}" r="{r*.35:.1f}" fill="#fff"/>')
    # hanging tendrils
    for _ in range(7):
        x = R.uniform(10, W - 10)
        top, ln = R.uniform(120, 170), R.uniform(40, 80)
        body.append(f'<path d="M{x:.1f} {top:.1f} q {R.uniform(-8, 8):.1f} {ln/2:.1f} {R.uniform(-4, 4):.1f} {ln:.1f}" stroke="#2f5a30" stroke-width="1.4" fill="none"/>')
        for k in range(4):
            yy = top + ln * (k + 1) / 5
            body.append(leaf(x + R.uniform(-3, 3), yy, 9, 4, R.choice([20, 160]) + R.uniform(-15, 15), '#4f8a44'))
    save('canopy.svg', W, H, UNIT + ''.join(body))

# ---------------------------------------------------------------- ivy (hangs down a post)
def ivy():
    W, H = 90, 420
    body = []
    pts = []
    for i in range(0, H + 1, 10):
        pts.append((45 + 16 * math.sin(i / 38) + 6 * math.sin(i / 13), i))
    d = 'M' + ' L'.join(f'{x:.1f} {y:.1f}' for x, y in pts)
    body.append(f'<path d="{d}" stroke="#4a3a22" stroke-width="2.2" fill="none" stroke-linecap="round"/>')
    for i, (x, y) in enumerate(pts[1:-2]):
        if i % 2: continue
        side = 1 if i % 4 == 0 else -1
        ln = R.uniform(15, 22) * (1 - y / H * .45)
        a = (10 if side > 0 else 170) + R.uniform(-25, 25)
        body.append(leaf(x, y, ln, ln * .5, a, R.choice(['#2f6233', '#3c7a3c', '#4b8d45']), 'rgba(0,0,0,.25)'))
        if R.random() < .35:
            body.append(f'<circle cx="{x + side*ln*.6:.1f}" cy="{y + 2:.1f}" r="1.6" fill="rgba(225,248,255,.8)"/>')
    save('ivy.svg', W, H, ''.join(body))

# ---------------------------------------------------------------- spiderweb in a top-right corner, with dew
def web():
    S = 150
    cx, cy = S, 0
    spokes = [92 + i * 11.5 for i in range(8)]
    body = []
    for a in spokes:
        r = math.radians(a)
        body.append(f'<path d="M{cx} {cy} L{cx + math.cos(r)*S*1.05:.1f} {cy + math.sin(r)*S*1.05:.1f}" stroke="rgba(255,255,255,.55)" stroke-width=".7"/>')
    for k, rad in enumerate(range(14, S, 13)):
        pts = []
        for a in spokes:
            r = math.radians(a)
            rr = rad * (1 + .06 * math.sin(a + k))
            pts.append((cx + math.cos(r) * rr, cy + math.sin(r) * rr))
        d = f'M{pts[0][0]:.1f} {pts[0][1]:.1f}' + ''.join(
            f' Q{(pts[i-1][0]+pts[i][0])/2 - 2:.1f} {(pts[i-1][1]+pts[i][1])/2 + 3:.1f} {pts[i][0]:.1f} {pts[i][1]:.1f}' for i in range(1, len(pts)))
        body.append(f'<path d="{d}" stroke="rgba(255,255,255,.42)" stroke-width=".6" fill="none"/>')
        for x, y in pts:
            if R.random() < .3:
                rr = R.uniform(.9, 1.8)
                body.append(f'<circle cx="{x:.1f}" cy="{y + rr*.6:.1f}" r="{rr:.1f}" fill="rgba(210,240,255,.85)"/>')
    save('web.svg', S, S, ''.join(body))

# ---------------------------------------------------------------- potted plant
def plant():
    W, H = 70, 90
    body = []
    for _ in range(14):
        a = R.uniform(-160, -20)
        ln = R.uniform(22, 38)
        body.append(leaf(35 + R.uniform(-6, 6), 58, ln, ln * .3, a, R.choice(['#2f6a35', '#3f8040', '#55974a']), 'rgba(0,0,0,.2)'))
    body.append('<path d="M17 58 H53 L49 88 H21 Z" fill="#9a5432"/><path d="M15 55 H55 V62 H15 Z" fill="#b8673d"/>'
                '<path d="M21 62 L23 86" stroke="rgba(255,255,255,.18)" stroke-width="3"/>')
    save('plant.svg', W, H, ''.join(body))

# ---------------------------------------------------------------- a single falling leaf
def falling():
    save('leaf.svg', 24, 24, leaf(3, 14, 19, 7, -25, '#c9932f', 'rgba(90,50,10,.5)'))
    save('leaf2.svg', 24, 24, leaf(3, 14, 18, 7, -25, '#7fae4a', 'rgba(30,60,10,.45)'))

canopy(); ivy(); web(); plant(); falling()
