#!/usr/bin/env python3
"""Imagen para compartir el repositorio (1280 x 640), en espanol y en ingles.

    python docs/social/generar.py

Imita la pantalla de arranque de la radio, con su logo y sus letras, sacados de manual/img y manual/fuentes.
Hace falta Pillow.
"""
# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
MANUAL = HERE.parent.parent / "manual"
W, H = 1280, 640
BG, INK = (214, 219, 208), (21, 24, 15)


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


def draw(out, tagline):
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)

    def put(bits, x0, y0, k):
        """cada punto, un cuadrado de k pixeles con una rendija, como en la pantalla"""
        for y, row in enumerate(bits):
            for x, on in enumerate(row):
                if on:
                    px, py = x0 + x * k, y0 + y * k
                    d.rectangle([px, py, px + k - 2, py + k - 2], fill=INK)

    logo = [r for r in (r[2:42] for r in screen("arranque")[4:48]) if any(r)]
    cols = [x for x in range(40) if any(r[x] for r in logo)]
    logo = [r[cols[0]:cols[-1] + 1] for r in logo]
    # lineas de texto: puntos, tamano del punto y hueco hasta la siguiente
    lines = [(text("K5 MESH", "K5Grande", 12), 12, 56), (text(tagline, "K5Chica", 7), 7, 36), (text("Quansheng UV-K5", "K5Chica", 7), 7, 0)]
    big, gap = 11, 64
    wide = max(len(b[0]) * k for b, k, _ in lines)
    x = (W - len(logo[0]) * big - gap - wide) // 2
    put(logo, x, (H - len(logo) * big) // 2, big)
    x += len(logo[0]) * big + gap
    y = (H - sum(len(b) * k + g for b, k, g in lines)) // 2
    for b, k, g in lines:
        put(b, x, y, k)
        y += len(b) * k + g
    d.rectangle([0, 0, W - 1, H - 1], outline=INK, width=20)
    im.quantize(16).save(HERE / out, optimize=True)


draw("social-preview.png", "mensajes en malla")
draw("social-preview-en.png", "mesh messaging")
