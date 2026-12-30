#!/usr/bin/env python3
"""Imagen para compartir el repositorio (1280 x 640), en espanol y en ingles.

    python docs/social/generar.py

Es una pantalla de 320 x 160 puntos dibujada como la de la radio: mismas letras, mismo logo y un chat real,
sacados de manual/img y manual/fuentes. Hace falta Pillow.
"""
# Licensed under the Apache License, Version 2.0
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
MANUAL = HERE.parent.parent / "manual"
W, H, S = 320, 160, 4
BG, INK, DOT = (214, 219, 208), (21, 24, 15), (207, 212, 201)


def screen(name):
    """captura del manual -> puntos; alli cada punto son 10 pixeles, con 3 puntos de margen"""
    im = Image.open(MANUAL / "img" / f"{name}.png").convert("L")
    return [[im.getpixel(((x + 3) * 10 + 4, (y + 3) * 10 + 4)) < 128 for x in range(128)] for y in range(64)]


def text(s, font, size):
    f = ImageFont.truetype(str(MANUAL / "fuentes" / f"{font}.ttf"), size)
    im = Image.new("1", (400, 40))
    d = ImageDraw.Draw(im)
    d.fontmode = "1"
    d.text((4, 4), s, 1, font=f)
    im = im.crop(im.getbbox())
    return [[im.getpixel((x, y)) != 0 for x in range(im.width)] for y in range(im.height)]


def draw(out, tagline, chat):
    im = Image.new("RGB", (W * S, H * S), BG)
    d = ImageDraw.Draw(im)

    def put(bits, x0, y0, k=1):
        """cada punto, un cuadrado de k x k con una rendija, como en la pantalla"""
        gap = max(1, k * S // 8)
        for y, row in enumerate(bits):
            for x, on in enumerate(row):
                if on:
                    px, py = (x0 + x * k) * S, (y0 + y * k) * S
                    d.rectangle([px, py, px + k * S - 1 - gap, py + k * S - 1 - gap], fill=INK)

    logo = [r for r in (r[2:42] for r in screen("arranque")[4:48]) if any(r)]
    put(logo, 18, 15, 2)
    put(text("K5 MESH", "K5Grande", 12), 113, 17, 3)
    put(text(tagline, "K5Chica", 7), 113, 56, 2)
    put(text("Quansheng UV-K5", "K5Chica", 7), 113, 78, 2)
    put([[x % 2 == 0 for x in range((W - 36) // 2)]], 18, 103, 2)
    # dos mensajes de la captura del manual
    put(screen(chat)[23:38], 18, 114, 2)
    d.rectangle([0, 0, W * S - 1, H * S - 1], outline=INK, width=5 * S)
    im.quantize(16).save(HERE / out, optimize=True)


draw("social-preview.png", "mensajes en malla", "chat")
draw("social-preview-en.png", "mesh messaging", "en/chat")
