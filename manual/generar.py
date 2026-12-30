#!/usr/bin/env python3
"""Genera las imagenes del manual y lo compila.

    python manual/generar.py --gcc <toolchain>/bin

Las pantallas salen del firmware real en el emulador, y las letras de pixeles, de font.c.
Hacen falta el compilador de Arm, Node, Pillow, fontTools, XeLaTeX (TeX Live) y Edge o Chrome para las capturas de la web.
"""
# Licensed under the Apache License, Version 2.0
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / "build" / "manual"
IMG = HERE / "img"
LANGS = {"es": IMG, "en": IMG / "en"}    # el ingles usa las de img/ cuando no hay otra
BG, INK, GAP = (214, 219, 208), (21, 24, 15), (205, 210, 199)

ap = argparse.ArgumentParser()
ap.add_argument("--gcc", default=os.environ.get("ARM_GCC_BIN", ""))
ap.add_argument("--solo-tex", action="store_true", help="no repetir las imagenes")
a = ap.parse_args()
OUT.mkdir(parents=True, exist_ok=True)
(IMG / "en").mkdir(parents=True, exist_ok=True)
(OUT / "web").mkdir(exist_ok=True)

INC = ["-I.", "-Iexternal/CMSIS_5/CMSIS/Core/Include", "-Iexternal/CMSIS_5/Device/ARM/ARMCM0/Include"]
RADIO = ["manual/capturas.c", "board.c", "radio.c", "settings.c", "frequencies.c", "misc.c", "dcs.c", "app/dtmf.c", "app/menu.c", "ui/menu.c", "ui/main.c", "ui/status.c",
         "ui/battery.c", "ui/fmradio.c", "ui/helper.c", "helper/battery.c", "bitmaps.c", "font.c", "external/printf/printf.c"]
MESH = ["tests/app_harness.c", "mesh/mesh.c", "mesh/fec.c", "app/mesh_app.c", "ui/mesh.c", "ui/helper.c", "font.c", "external/printf/printf.c"]
DEFS = ["-DENABLE_MESH", "-DENABLE_FMRADIO", "-DPRINTF_INCLUDE_CONFIG_H", '-DVERSION_STRING="v0.1"']
RADIO_DEFS = DEFS + ["-DENABLE_WIDE_RX", "-DENABLE_KEEP_MEM_NAME", "-DENABLE_BIG_FREQ", "-DENABLE_RSSI_BAR", "-ffunction-sections", "-fdata-sections", "-Wl,--gc-sections", "-Wl,--unresolved-symbols=ignore-all"]


def run(cmd, **kw):
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", **kw)
    if r.returncode:
        sys.exit(" ".join(map(str, cmd[:2])) + "\n" + r.stdout[-3000:] + r.stderr[-3000:])
    return r.stdout


def elf(name, sources, defs):
    gcc = str(Path(a.gcc) / "arm-none-eabi-gcc") if a.gcc else "arm-none-eabi-gcc"
    run([gcc, "-mcpu=cortex-m0", "-mthumb", "-Os", "-fno-move-loop-invariants", "-fno-tree-dominator-opts", "-std=c11", *defs, *INC, *sources, "-nostartfiles", "--specs=nano.specs",
         "-Wl,-e,Entry", "-Wl,-Ttext=0x100", "-Wl,-Tdata=0x20000000", "-o", str(OUT / name)])


def lcd(rows, file, s=10):
    """Un punto por pixel, con la rejilla que se ve en la pantalla de verdad."""
    m = 3
    im = Image.new("RGB", ((len(rows[0]) + 2 * m) * s, (len(rows) + 2 * m) * s), BG)
    d = ImageDraw.Draw(im)
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c == "1":
                x0, y0 = (x + m) * s, (y + m) * s
                d.rectangle([x0, y0, x0 + s - 2, y0 + s - 2], fill=INK)
    im.quantize(8).save(file, optimize=True)


# ---------------------------------------------------------------- letras de la radio -> TTF
def table(name):
    t = re.search(r"const uint8_t " + name + r"\[.*?=\s*\{(.*?)\n\};", (ROOT / "font.c").read_text("utf-8", "replace"), re.S).group(1)
    t = re.sub(r"//.*|/\*.*?\*/", "", t)
    return [[int(v, 0) for v in re.findall(r"0x[0-9A-Fa-f]+|0b[01]+|\b\d+\b", g)] for g in re.findall(r"\{([^{}]*)\}", t)]


def glyphs(name, pages):
    """codigo -> conjunto de pixeles (x, y), y hacia abajo"""
    r = {32: (0, set())}                   # la tabla empieza en "!"
    for i, g in enumerate(table(name)):
        w = len(g) // pages
        r[33 + i] = (w, {(x, y + 8 * p) for p in range(pages) for x in range(w) for y in range(8) if g[p * w + x] >> y & 1})
    return r


def accents(r, big):
    """La fuente de la radio es ASCII: las tildes se anaden aqui, solo para el manual."""
    def box(ps):
        return min(x for x, _ in ps), max(x for x, _ in ps), min(y for _, y in ps), max(y for _, y in ps)
    t = 2 if big else 1

    def mark(ps, kind):
        x0, x1, y0, _ = box(ps)
        c = (x0 + x1) // 2
        shape = {"acute": [(1, 0), (0, 1)], "tilde": [(-1, 1), (0, 0), (1, 1), (2, 0)], "dier": [(-1, 1), (1, 1)]}[kind]
        return {(c + dx * t + i, y0 - 3 * t + dy * t + j) for dx, dy in shape for i in range(t) for j in range(t)}
    dot = lambda ps: {(x, y) for x, y in ps if y > box(ps)[2] + t}
    for ch, (b, k) in {"á": "a'", "é": "e'", "í": "i'", "ó": "o'", "ú": "u'", "ñ": "n~", "ü": "u:", "Á": "A'", "É": "E'", "Í": "I'", "Ó": "O'", "Ú": "U'", "Ñ": "N~"}.items():
        w, ps = r[ord(b)]
        ps = dot(ps) if b == "i" else ps
        r[ord(ch)] = (w, ps | mark(ps, {"'": "acute", "~": "tilde", ":": "dier"}[k]))
    for ch, b in {"¿": "?", "¡": "!"}.items():
        w, ps = r[ord(b)]
        x0, x1, y0, y1 = box(ps)
        r[ord(ch)] = (w, {(x0 + x1 - x, y0 + y1 - y) for x, y in ps})
    r[ord("·")] = (r[46][0], {(x, y - 3 * t) for x, y in r[46][1]})
    return r


def font(name, family, pages, base, space):
    """base: fila de la linea de apoyo. Cada pixel, un cuadrado de 100 unidades"""
    u = 100
    g = accents(glyphs(name, pages), pages > 1)
    order, cmap, tt, metrics = [".notdef"], {}, {".notdef": TTGlyphPen(None).glyph()}, {".notdef": (u * 4, 0)}
    for code, (w, ps) in sorted(g.items()):
        n = f"u{code:04X}"
        pen = TTGlyphPen(None)
        left = min((x for x, _ in ps), default=0)
        adv = (max((x for x, _ in ps), default=0) - left + 1 + (2 if pages > 1 else 1)) * u if ps else space * u
        for x, y in sorted(ps):
            x0, y0 = (x - left) * u, (base - y - 1) * u
            pen.moveTo((x0, y0)); pen.lineTo((x0, y0 + u)); pen.lineTo((x0 + u, y0 + u)); pen.lineTo((x0 + u, y0)); pen.closePath()
        order.append(n); cmap[code] = n; tt[n] = pen.glyph(); metrics[n] = (adv, 0)
    fb = FontBuilder(u * base, isTTF=True)
    fb.setupGlyphOrder(order); fb.setupCharacterMap(cmap); fb.setupGlyf(tt); fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=u * (base + 4), descent=-u * 4)
    fb.setupNameTable({"familyName": family, "styleName": "Regular"}); fb.setupOS2(sTypoAscender=u * (base + 4), sTypoDescender=-u * 4, usWinAscent=u * (base + 4), usWinDescent=u * 4); fb.setupPost()
    fb.save(HERE / "fuentes" / f"{family}.ttf")


# ---------------------------------------------------------------- dibujos de 16 x 16 para los avisos
ICONS = {
    "peligro": """
.......##.......
.......##.......
......####......
......#..#......
.....##..##.....
.....#.##.#.....
....##.##.##....
....#..##..#....
...##..##..##...
...#...##...#...
..##...##...##..
..#....##....#..
.##..........##.
.#.....##.....#.
##.....##.....##
################""",
    "aviso": """
................
.......##.......
.....######.....
....########....
...###....###...
...##......##...
...##......##...
...##......##...
...##......##...
...##......##...
..###......###..
..##........##..
.##############.
.##############.
......####......
.......##.......""",
    "nota": """
................
..###########...
..#.........##..
..#.........###.
..#..######...#.
..#...........#.
..#..########.#.
..#...........#.
..#..########.#.
..#...........#.
..#..######...#.
..#...........#.
..#..####.....#.
..#...........#.
..#############.
................""",
    "consejo": """
.......##.......
.#............#.
..#..######..#..
....##....##....
...##......##...
...#........#...
#..#..#..#..#..#
...#..#..#..#...
...##.####.##...
....##.##.##....
.....#.##.#.....
.....######.....
................
.....######.....
................
......####......""",
}


# ---------------------------------------------------------------- la web, con una configuracion de ejemplo
WEB = """
const e = new Uint8Array(8192).fill(255); UVK5.initMesh(e, (n) => new Uint32Array(n).map((_, i) => 0x15502745 + i * 977));
const m = UVK5.getMesh(e); m.name = "%s"; UVK5.putMesh(e, m); meshOk = true; original = e.slice(); load(e.slice()); refreshButtons();
say("Radio leída (K5-MESH v0.1). Guarda una copia de seguridad antes de cambiar nada.", "ok"); I18N.set("%s"); $("lang").value = I18N.lang;
"""
WEB_WRITE = """
prefs.sql = 3; prefs.f1s = 7; rows.push([0, { ...UVK5.blankRecord(), rx: 14550000, sl1: true, sl2: false, name: "%s" }]); listChannels(); show("radio"); $("write").click(); document.activeElement.blur();
"""


def web():
    names = [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"]
    exe = next((p for d in ("ProgramFiles(x86)", "ProgramFiles") for n in names if (p := Path(os.environ.get(d, "")) / n).exists()), None)
    if not exe:
        print("sin Edge ni Chrome: se dejan las capturas de la web que hubiera")
        return
    html = (ROOT / "web" / "programador.html").read_text("utf-8").replace("@media (prefers-color-scheme: dark)", "@media not all").replace("color-scheme: light dark", "color-scheme: light")

    def shot(lang, name, js, h):
        page = OUT / "web" / f"{name}-{lang}.html"
        page.write_text(html.replace("</body>", f"<script>{js}</script></body>"), "utf-8")
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as prof:
            subprocess.run([str(exe), "--headless=new", "--disable-gpu", f"--user-data-dir={prof}", "--force-device-scale-factor=2", "--hide-scrollbars", f"--window-size=1000,{h}",
                            f"--screenshot={OUT / 'web' / f'{name}-{lang}.png'}", page.as_uri()], capture_output=True, timeout=60)
        Image.open(OUT / "web" / f"{name}-{lang}.png").convert("RGB").quantize(64).save(LANGS[lang] / f"{name}.png", optimize=True)

    with ThreadPoolExecutor(2) as ex:
        jobs = []
        for lang, who, call in (("es", "Ana", "Llamada"), ("en", "Ann", "Calling")):
            js = WEB % (who, lang)
            jobs += [ex.submit(shot, lang, "web-mensajeria", js, 760), ex.submit(shot, lang, "web-escribir", js + WEB_WRITE % call, 520)]
        for j in jobs:
            j.result()


def tex(name):
    for _ in range(2):
        subprocess.run(["xelatex", "-interaction=nonstopmode", "-halt-on-error", f"-output-directory={OUT}", f"{name}.tex"], cwd=HERE, stdout=subprocess.DEVNULL)
    log = (OUT / f"{name}.log").read_text("utf-8", "replace")
    bad = [l for l in log.splitlines() if re.match(r"!|Overfull|LaTeX Warning: Ref|Missing character", l)]
    if "!" in {l[:1] for l in bad} or not (OUT / f"{name}.pdf").exists():
        sys.exit(name + "\n" + log[-1500:])
    (HERE / f"{name}.pdf").write_bytes((OUT / f"{name}.pdf").read_bytes())
    return name + ": " + ("\n".join(bad[:25]) or "sin avisos de LaTeX")


def main():
    if not a.solo_tex:
        (HERE / "fuentes").mkdir(exist_ok=True)
        font("gFontBig", "K5Grande", 2, 12, 5)
        font("gFontSmall", "K5Chica", 1, 7, 4)
        for n, t in ICONS.items():
            rows = [r.replace("#", "1").replace(".", "0") for r in t.strip().split("\n")]
            assert [len(r) for r in rows] == [16] * 16, n
            im = Image.new("RGBA", (320, 320))
            d = ImageDraw.Draw(im)
            for y, r in enumerate(rows):
                for x, c in enumerate(r):
                    if c == "1":
                        d.rectangle([x * 20, y * 20, x * 20 + 18, y * 20 + 18], fill=INK)
            im.save(IMG / f"icono-{n}.png", optimize=True)
        with ThreadPoolExecutor(4) as ex:
            for j in [ex.submit(elf, "cap.elf", RADIO, RADIO_DEFS), ex.submit(elf, "cap_ham.elf", RADIO + ["app/ham.c"], RADIO_DEFS + ["-DENABLE_HAM"]),
                      ex.submit(elf, "app.elf", MESH + ["mesh/aes256.c"], DEFS), ex.submit(elf, "app_ham.elf", MESH + ["app/ham.c"], DEFS + ["-DENABLE_HAM"]),
                      ex.submit(elf, "app-en.elf", MESH + ["mesh/aes256.c"], DEFS + ["-DENABLE_ENGLISH"]), ex.submit(elf, "app_ham-en.elf", MESH + ["app/ham.c"], DEFS + ["-DENABLE_HAM", "-DENABLE_ENGLISH"])]:
                j.result()

        def screens(lang):
            s = "" if lang == "es" else "-" + lang
            env = {**os.environ, "IDIOMA": lang, "CAP_ELF": str(OUT / "cap.elf"), "CAP_HAM_ELF": str(OUT / "cap_ham.elf"), "APP_ELF": str(OUT / f"app{s}.elf"), "APP_HAM_ELF": str(OUT / f"app_ham{s}.elf")}
            print(lang, run(["node", "manual/capturas.mjs", str(OUT / f"pantallas{s}.json")], env=env).strip())
            r = json.loads((OUT / f"pantallas{s}.json").read_text())
            for n, rows in r.items():
                lcd(rows, LANGS[lang] / f"{n}.png")
            return r
        with ThreadPoolExecutor(3) as ex:
            jobs = [ex.submit(screens, "es"), ex.submit(screens, "en"), ex.submit(web)]
            shots = [j.result() for j in jobs][0]
        # el logo solo, sin fondo
        rows = [r[2:42] for r in shots["arranque"][8:48]]
        im = Image.new("RGBA", (400, 400))
        d = ImageDraw.Draw(im)
        for y, r in enumerate(rows):
            for x, c in enumerate(r):
                if c == "1":
                    d.rectangle([x * 10, y * 10, x * 10 + 8, y * 10 + 8], fill=INK)
        im.save(IMG / "logo.png", optimize=True)
    with ThreadPoolExecutor(2) as ex:
        print("\n".join(ex.map(tex, ["manual", "manual-en"])))


main()
