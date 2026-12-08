"""Genera los iconos de la app (campo con surcos y una chincheta)."""
from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "static", "icons")


def draw(size, maskable=False):
    s = 4  # sobremuestreo para bordes suaves
    W = size * s
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    green, dark, wheat = (47, 107, 49, 255), (32, 74, 34, 255), (233, 196, 106, 255)
    if maskable:
        d.rectangle([0, 0, W, W], fill=green)
        pad = int(W * 0.18)
    else:
        d.rounded_rectangle([0, 0, W - 1, W - 1], radius=int(W * 0.22), fill=green)
        pad = int(W * 0.1)
    inner = W - 2 * pad
    # campo (trapecio en perspectiva) con surcos
    top, bottom = pad + int(inner * 0.45), pad + int(inner * 0.95)
    left_b, right_b = pad + int(inner * 0.02), pad + int(inner * 0.98)
    left_t, right_t = pad + int(inner * 0.22), pad + int(inner * 0.78)
    d.polygon([(left_t, top), (right_t, top), (right_b, bottom), (left_b, bottom)], fill=wheat)
    for i in range(1, 6):
        t = i / 6
        xt = left_t + (right_t - left_t) * t
        xb = left_b + (right_b - left_b) * t
        d.line([(xt, top), (xb, bottom)], fill=(196, 150, 60, 255), width=max(2, W // 90))
    # chincheta
    cx, cy, r = W // 2, pad + int(inner * 0.30), int(inner * 0.20)
    d.polygon([(cx - int(r * 0.78), cy + int(r * 0.55)), (cx + int(r * 0.78), cy + int(r * 0.55)), (cx, cy + int(r * 2.0))], fill=(214, 48, 49, 255))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(214, 48, 49, 255))
    d.ellipse([cx - r // 2.4, cy - r // 2.4, cx + r // 2.4, cy + r // 2.4], fill=(255, 255, 255, 255))
    return img.resize((size, size), Image.LANCZOS)


os.makedirs(OUT, exist_ok=True)
draw(192).save(os.path.join(OUT, "icon-192.png"))
draw(512).save(os.path.join(OUT, "icon-512.png"))
draw(512, maskable=True).save(os.path.join(OUT, "icon-maskable-512.png"))
print("ok")
