# The approved Cars by Youni post (design canvas "Post-*" artboards), drawn on the server.
# GET /api/render?d=<base64url JSON>&s=<signature>  ->  1080x1350 JPEG
# d: {src, name, price, tag: great|affluent|sold, palette, condition, fuel, body, band, box: [x0,y0,x1,y1] of the car, 0-1}
# s: first 24 hex of HMAC-SHA256(CRON_SECRET, d), made by renderUrl() in _lib.js, so nobody else can spend our function time.
import base64, hashlib, hmac, io, json, os, urllib.request
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
W, H = 1080, 1350
PALETTE = {'graphite': '1b1c20', 'slate': '1f2a36', 'midnight': '111a2c', 'espresso': '241a12', 'forest': '122019'}
TAG = {'great': ('f5a623', '0d0d0f'), 'affluent': ('d9b26f', '0d0d0f'), 'sold': ('d63b3b', 'ffffff')}  # ribbon colour, text on it
FUEL = {'Fuel': 'f0d9b5', 'Electric': '7fd6c4', 'Hybrid': 'a8d58a'}
DEFAULT_BOX = [0.08, 0.12, 0.92, 0.92]


def rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def font(name, size):
    return ImageFont.truetype(os.path.join(ROOT, 'fonts', name), size)


def tracked(draw, xy, text, f, fill, spacing, anchor='la'):
    # CSS letter-spacing: Pillow has none, so place letters one by one.
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=f, fill=fill, anchor=anchor)
        x += f.getlength(ch) + spacing
    return x - spacing


def tracked_width(text, f, spacing):
    return sum(f.getlength(c) for c in text) + spacing * (len(text) - 1)


def backdrop(photo, box, shadow, glow):
    """The canvas samples' look: the car sharp in a feathered band over a blurred, tinted copy of the photo, then graded."""
    iw, ih = photo.size
    x0, y0, x1, y1 = box
    # place the car ~930px wide from x 16, sitting at y 960 (where the samples put it); cap the zoom on small cars
    bw = min(930 / max(x1 - x0, 0.2), W * 2.2)
    bh = bw * ih / iw
    bx, by = 16 - x0 * bw, 960 - y1 * bh
    sh = np.array(rgb(shadow), np.float32) / 255
    hi = np.array(rgb(glow), np.float32) / 255

    s = max(W / iw, H / ih)
    cover = photo.resize((int(iw * s) + 1, int(ih * s) + 1), Image.LANCZOS)
    cx, cy = (cover.width - W) // 2, (cover.height - H) // 2
    q = cover.crop((cx, cy, cx + W, cy + H)).resize((W // 4, H // 4), Image.BILINEAR).filter(ImageFilter.GaussianBlur(12))
    fill = np.asarray(q.resize((W, H), Image.BILINEAR), np.float32) / 255 * 0.38 + sh * 0.62

    band = photo.resize((max(1, int(bw)), max(1, int(bh))), Image.LANCZOS)
    layer = Image.new('RGB', (W, H))
    layer.paste(band, (int(bx), int(by)))
    a = Image.new('L', (W, H), 0)
    a.paste(255, (max(int(bx), 0), max(int(by), 0), min(int(bx + bw), W), min(int(by + bh), H)))
    a = np.asarray(a, np.float32) / 255
    yy = np.arange(H, dtype=np.float32)[:, None]
    top, bot = max(by, 0), min(by + bh, H)
    a = a * np.clip((yy - top) / 173, 0, 1) * np.clip((bot - yy) / 173, 0, 1)
    a = np.asarray(Image.fromarray((a ** 0.8 * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(4)), np.float32)[..., None] / 255
    c = np.asarray(layer, np.float32) / 255 * a + fill * (1 - a)

    # grade: contrast, shadows pulled to the palette, highlights warmed by the tag colour
    c = np.clip(0.5 + (c - 0.5) * 1.18, 0, 1)
    lum = (0.299 * c[..., 0] + 0.587 * c[..., 1] + 0.114 * c[..., 2])[..., None]
    k = 0.35 * (1 - lum) ** 2
    c = c * (1 - k) + sh * k
    k = 0.12 * lum ** 3
    c = c * (1 - k) + hi * k
    c = np.clip(lum + (c - lum) * 0.88, 0, 1)

    yv, xv = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.sqrt(((xv - W * 0.5) / (W * 0.75)) ** 2 + ((yv - H * 0.47) / (H * 0.7)) ** 2)
    c *= np.clip(1 - 0.55 * np.clip(d - 0.35, 0, 1) ** 1.4, 0, 1)[..., None]
    g = (np.clip((yv - H * 0.68) / (H * 0.32), 0, 1) ** 1.2 * 0.92)[..., None]  # fade into the palette under the type
    c = c * (1 - g) + sh * g
    lb = (np.clip(1 - np.sqrt((xv / (W * 0.9)) ** 2 + ((yv - H) / (H * 0.45)) ** 2), 0, 1) ** 1.5 * 0.5)[..., None]
    c = c * (1 - lb) + sh * lb
    c += hi * (np.clip(1 - np.sqrt((xv / (W * 0.35)) ** 2 + (yv / (H * 0.2)) ** 2), 0, 1) ** 2 * 0.30)[..., None]  # glow behind the logo
    c += hi * (np.clip(1 - np.sqrt(((xv - W * 0.35) / (W * 0.6)) ** 2 + ((yv - H * 1.02) / (H * 0.16)) ** 2), 0, 1) ** 2 * 0.28)[..., None]
    c += np.random.default_rng(7).normal(0, 0.018, (H, W, 1)).astype(np.float32)  # film grain
    return Image.fromarray((np.clip(c, 0, 1) * 255).astype(np.uint8)).convert('RGBA')


def car_box(b):
    # Only trust a box that looks like a car: fractions, in order, at least 15% of the photo wide.
    try:
        x0, y0, x1, y1 = (float(v) for v in b)
    except (TypeError, ValueError):
        return DEFAULT_BOX
    ok = 0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1 and x1 - x0 >= 0.15 and y1 - y0 >= 0.1
    return [x0, y0, x1, y1] if ok else DEFAULT_BOX


def render(o, photo):
    tag = o.get('tag') if o.get('tag') in TAG else 'great'
    ribbon, on_ribbon = TAG[tag]
    img = backdrop(photo.convert('RGB'), car_box(o.get('box')), PALETTE.get(o.get('palette'), PALETTE['graphite']), ribbon)
    d = ImageDraw.Draw(img)
    dm8 = lambda s: font('DMSans-800.ttf', s)

    # logo + wordmark, top left
    logo = Image.open(os.path.join(ROOT, 'brand', 'logo.png')).convert('RGBA').resize((56, 56), Image.LANCZOS)
    m = Image.new('L', (56, 56), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, 55, 55), 12, fill=255)
    logo.putalpha(m)
    img.alpha_composite(logo, (48, 48))
    f = dm8(17)
    tracked(d, (118, 77), 'CARS BY YOUNI', f, 'white', 17 * 0.22, 'lm')

    # bookmark ribbon: its colour is the tag, the model name runs down it (no tag word)
    rib = Image.open(os.path.join(ROOT, 'brand', f'ribbon-{tag}.png')).convert('RGBA')
    img.alpha_composite(rib, (W - 6 - rib.width, 0))
    words = str(o.get('name') or '').split()
    words = words[1:] if words and words[0].isdigit() and len(words[0]) == 4 else words  # drop a leading year
    words = words[1:] if len(words) > 2 else words  # and the make: "Toyota Land Cruiser Prado" -> "Land Cruiser Prado"
    short = ' '.join(words).upper()
    size = 112
    while size > 56 and font('Anton-Regular.ttf', size).getlength(short) > 880:
        size -= 4
    fa = font('Anton-Regular.ttf', size)
    l, t, r, b = fa.getbbox(short)
    lay = Image.new('RGBA', (r - l + 4, b - t + 4))
    ImageDraw.Draw(lay).text((2 - l, 2 - t), short, font=fa, fill='#' + on_ribbon)
    lay = lay.rotate(-90, expand=True)
    img.alpha_composite(lay, (W - 36 - 75 - lay.width // 2, 70))

    # price, full name, footer: stacked up from 100px above the bottom
    fp, fn, ff = font('Anton-Regular.ttf', 150), dm8(30), font('DMSans-500.ttf', 15)
    price = 'SOLD' if tag == 'sold' else str(o.get('price') or '')
    name = str(o.get('name') or '').upper()
    y = H - 100 - 18
    d.rectangle((52, y + 8, 92, y + 10), fill='#' + ribbon)
    d.text((104, y + 9), 'Checked before listing · autoprimecars.vercel.app', font=ff, fill='#e9e6df', anchor='lm')
    y -= 16 + 10
    nb = fn.getbbox('HG')
    tracked(d, (52, y - nb[3]), name, fn, 'white', 30 * 0.02)
    y -= (nb[3] - nb[1]) + 22
    pb = fp.getbbox('₦0')
    d.text((52, y - pb[3]), price, font=fp, fill='white')

    # filter strip along the bottom edge
    segs = [('Condition', o.get('condition'), 'f6f5f2', '0d0d0f'), ('Fuel', o.get('fuel'), FUEL.get(o.get('fuel'), 'f0d9b5'), '0d0d0f'),
            ('Body', o.get('body'), 'c9d3e0', '0d0d0f'), ('Price', 'Sold' if tag == 'sold' else o.get('band'), ribbon, on_ribbon)]
    fl, fv = dm8(11), dm8(18)
    for i, (label, value, bg, fg) in enumerate(segs):
        x = i * 270
        d.rectangle((x, H - 64, x + 270, H), fill='#' + bg)
        lab = Image.new('RGBA', (250, 20))
        tracked(ImageDraw.Draw(lab), (0, 2), label.upper(), fl, '#' + fg, 11 * 0.2)
        lab.putalpha(lab.getchannel('A').point(lambda v: int(v * 0.7)))
        img.alpha_composite(lab, (x + 20, H - 54))
        value = str(value or '—')
        while fv.getlength(value) > 232 and len(value) > 2:
            value = value[:-2] + '…'
        d.text((x + 20, H - 36), value, font=fv, fill='#' + fg)

    img = img.convert('RGB')
    if o.get('w') in (200, 600, 800, 1080):  # smaller copies for phones
        img = img.resize((o['w'], o['w'] * H // W), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, 'JPEG', quality=85, progressive=True)
    return out.getvalue()


def sign(d):
    return hmac.new(os.environ.get('CRON_SECRET', '').encode(), d.encode(), hashlib.sha256).hexdigest()[:24]


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        qs = parse_qs(urlparse(self.path).query)
        d, s = qs.get('d', [''])[0], qs.get('s', [''])[0]
        if not os.environ.get('CRON_SECRET') or not hmac.compare_digest(sign(d), s):
            self.send_response(401)
            self.end_headers()
            return
        try:
            o = json.loads(base64.urlsafe_b64decode(d + '=' * (-len(d) % 4)))
            w = qs.get('w', [''])[0]  # unsigned on purpose: only these few sizes are drawn, so it can't be abused
            o['w'] = int(w) if w in ('200', '600', '800', '1080') else None
            src = str(o.get('src', ''))
            if not src.startswith(('https://res.cloudinary.com/', 'https://lh3.googleusercontent.com/', 'https://drive.google.com/')):
                raise ValueError('photo must come from our Cloudinary or Drive')
            with urllib.request.urlopen(src, timeout=20) as r:
                photo = Image.open(io.BytesIO(r.read(15_000_000)))
            body = render(o, photo)
        except Exception as e:
            self.send_response(500)
            self.send_header('Content-Type', 'text/plain')
            self.end_headers()
            self.wfile.write(str(e)[:300].encode())
            return
        self.send_response(200)
        self.send_header('Content-Type', 'image/jpeg')
        self.send_header('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable')  # same d+s = same picture
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':  # local check: python3 api/render.py photo.jpg out.jpg '{"name": ...}'
    import sys
    open(sys.argv[2], 'wb').write(render(json.loads(sys.argv[3]), Image.open(sys.argv[1])))
