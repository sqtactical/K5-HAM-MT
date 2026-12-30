#!/usr/bin/env python3
"""Imagen para compartir el repositorio (1280 x 640) y animacion del README, en espanol y en ingles.

    python docs/social/generar.py            (solo las imagenes fijas)
    python docs/social/generar.py --demo     (tambien la animacion del README; antes hay que ejecutar manual/generar.py)

Imita la pantalla de arranque de la radio, con su logo y sus letras, sacados de manual/img y manual/fuentes.
Hace falta Pillow.
"""
# SPDX-License-Identifier: AGPL-3.0-only
import base64
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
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


# ---------------------------------------------------------------- animacion: dos pantallas y, en medio, la radio que repite
def demo(lang):
    s = "" if lang == "es" else "-" + lang
    build = MANUAL.parent / "build" / "manual"
    data = build / f"demo{s}.json"
    subprocess.run(["node", str(HERE / "demo.mjs"), str(data)], check=True, env={**os.environ, "IDIOMA": lang, "APP_ELF": str(build / f"app{s}.elf")})
    d = json.loads(data.read_text())
    k, mid, m, top = 4, 52, 9, 16
    w, h = m * 2 + 128 * 2 + mid, top + 64 + 9
    COPPER = (255, 138, 60)
    bar = screen("chat")[:8]
    radio = [".#......", ".#......", ".#......", "########", "#......#", "#......#", "#......#", "########", "#.#..#.#", "########", "#.#..#.#", "########", "#.#..#.#", "########"]

    def frame(f):
        im = Image.new("RGB", (w * k, h * k), INK)
        g = ImageDraw.Draw(im)

        def put(bits, x0, y0, color):
            for y, row in enumerate(bits):
                for x, on in enumerate(row):
                    if on:
                        g.rectangle([(x0 + x) * k, (y0 + y) * k, (x0 + x) * k + k - 2, (y0 + y) * k + k - 2], fill=color)
        for i, side in ((0, "a"), (2, "c")):
            x0 = m if i == 0 else m + 128 + mid
            g.rectangle([(x0 - 2) * k, (top - 2) * k, (x0 + 130) * k - 1, (top + 66) * k - 1], fill=BG)
            fb = base64.b64decode(f[side])
            put(bar + [[fb[(y >> 3) * 128 + x] >> (y & 7) & 1 for x in range(128)] for y in range(56)], x0, top, INK)
            put(text(d["names"][i], "K5Chica", 7), x0, 4, COPPER if f["air"] == f"tx{i}" else BG)
        cx = m + 128 + mid // 2
        now = f["air"]
        put([[c == "#" for c in r] for r in radio], cx - 4, top + 24, COPPER if now == "tx1" else BG)
        n = text(d["names"][1], "K5Chica", 7)
        put(n, cx - len(n[0]) // 2, top + 42, COPPER if now == "tx1" else BG)
        # flechas de puntos: quien transmite, hacia quien le oye
        y = top + 32
        for on, xs, tip, way in ((now == "tx0", range(m + 132, cx - 9, 3), cx - 9, 1), (now == "tx1", range(cx + 7, cx + mid // 2 - 6, 3), cx + mid // 2 - 5, 1),
                                 (now == "tx1", range(m + 134, cx - 6, 3), m + 132, -1), (now == "tx2", range(cx + 9, cx + mid // 2 - 2, 3), cx + 8, -1)):
            if on:
                put([[True]], tip, y, COPPER)
                for q in (1, 2):
                    put([[True]], tip - way * q, y - q, COPPER)
                    put([[True]], tip - way * q, y + q, COPPER)
                for x in xs:
                    put([[True]], x, y, COPPER)
        return im

    pal = Image.new("P", (1, 1))
    pal.putpalette([c for rgb in (BG, INK, COPPER) for c in rgb] + [0] * (768 - 9))
    ims = [frame(f).quantize(palette=pal, dither=Image.Dither.NONE) for f in d["frames"]]
    ims[0].save(HERE / f"demo{s}.gif", save_all=True, append_images=ims[1:], duration=[max(20, f["ms"] // 10 * 10) for f in d["frames"]], loop=0, optimize=False)


if "--demo" in sys.argv:
    with ThreadPoolExecutor(2) as ex:
        list(ex.map(demo, ["es", "en"]))
