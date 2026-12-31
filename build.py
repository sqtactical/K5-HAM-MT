#!/usr/bin/env python3
"""Compila el firmware en Windows sin make ni crcmod.

Lee la configuracion y la lista de objetos del Makefile, compila en paralelo
y genera build/<nombre>/firmware.bin y firmware.packed.bin.

  python build.py --gcc C:/ruta/al/toolchain/bin
  python build.py --gcc ... --name ham ENABLE_HAM=1        (version para radioaficionados)
  python build.py --gcc ... --name en ENABLE_ENGLISH=1     (en ingles; se puede combinar con ENABLE_HAM=1)
  python build.py --gcc ... --name mt ENABLE_MT=1          (HAM con el protocolo de Meshtastic, sin radio FM)
"""
# SPDX-License-Identifier: AGPL-3.0-only
import argparse
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FLASH_LIMIT = 60 * 1024


def parse_makefile(overrides):
    """Interpreta el subconjunto de make que usa este Makefile."""
    text = (ROOT / "Makefile").read_text(encoding="utf-8").replace("\\\n", " ")
    var = {"OS": "Windows_NT"}
    objs, defs = [], []
    stack = []
    for raw in text.splitlines():
        if raw.startswith("\t") and re.match(r"\t(\$|-|@|/|k5prog|make|\./)", raw):
            continue
        line = raw.split("#")[0].strip() if not raw.strip().startswith("CFLAGS") else raw.strip()
        if not line:
            continue
        m = re.match(r"ifeq \(\$\((\w+)\),\s*(\w+)\)$", line)
        if m:
            stack.append(var.get(m[1], "") == m[2])
            continue
        m = re.match(r"ifeq \(\$\(filter (.+?),1\),1\)$", line)
        if m:
            stack.append(any(var.get(n) == "1" for n in re.findall(r"\$\((\w+)\)", m[1])))
            continue
        if re.match(r"(ifeq|ifneq|ifdef|ifndef)\b", line):
            stack.append(False)
            continue
        if line.startswith("else"):
            stack[-1] = not stack[-1]
            continue
        if line == "endif":
            stack.pop()
            continue
        if not all(stack):
            continue
        m = re.match(r"(ENABLE_\w+)\s*:=\s*(\w+)", line)
        if m:
            var[m[1]] = overrides.get(m[1], m[2])
            continue
        m = re.match(r"OBJS \+= (\S+\.o)", line)
        if m:
            objs.append(m[1])
        m = re.match(r"CFLAGS\s*\+= -D(ENABLE_\w+)$", line)
        if m:
            defs.append(m[1])
    unknown = set(overrides) - set(var)
    if unknown:
        sys.exit("Opciones desconocidas: " + ", ".join(sorted(unknown)))
    return var, objs, defs


def crc16_xmodem(data):
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021 if crc & 0x8000 else crc << 1) & 0xFFFF
    return crc


def pack(plain, version):
    src = (ROOT / "fw-pack.py").read_text(encoding="utf-8")
    key = bytes(int(x, 16) for x in re.findall(r"0x[0-9A-F]{2}\b", src.split("]")[0]))
    if len(key) != 128:
        sys.exit("No se pudo leer la tabla de fw-pack.py")
    tag = ("*" + version).encode("ascii")[:16].ljust(16, b"\0")
    data = plain[:0x2000] + tag + plain[0x2000:]
    data = bytes(b ^ key[i % 128] for i, b in enumerate(data))
    return data + crc16_xmodem(data).to_bytes(2, "little")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gcc", default=os.environ.get("ARM_GCC_BIN", ""))
    ap.add_argument("--name", default="release")
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument("--version", default="v0.3")
    ap.add_argument("options", nargs="*", help="ENABLE_X=0/1")
    a = ap.parse_args()
    overrides = dict(o.split("=", 1) for o in a.options)
    if overrides.get("ENABLE_MT") == "1":
        overrides = {"ENABLE_HAM": "1", "ENABLE_FMRADIO": "0", "ENABLE_SCAN_RANGES": "0", **overrides}
    var, objs, defs = parse_makefile(overrides)
    out = ROOT / "build" / a.name
    tool = lambda n: str(Path(a.gcc) / f"arm-none-eabi-{n}") if a.gcc else f"arm-none-eabi-{n}"

    author = "K5-HAM-MT" if var["ENABLE_MT"] == "1" else "K5-HAM" if var["ENABLE_HAM"] == "1" else "K5-MESH"
    lto = var["ENABLE_LTO"] == "1"
    cpu = ["-mcpu=cortex-m0"]
    cflags = cpu + ["-Os", "-fno-move-loop-invariants", "-fno-tree-dominator-opts", "-Wall", "-Werror", "-Wextra",
                    "-fno-delete-null-pointer-checks", "-std=c11",
                    "-DPRINTF_INCLUDE_CONFIG_H",
                    f'-DAUTHOR_STRING="{author}"', f'-DVERSION_STRING="{a.version}"']
    cflags += ["-flto", "-flto-partition=one"] if lto else ["-ffunction-sections", "-fdata-sections"]
    cflags += [f"-D{d}" for d in defs]
    inc = ["-I.", "-Iexternal/CMSIS_5/CMSIS/Core/Include",
           "-Iexternal/CMSIS_5/Device/ARM/ARMCM0/Include"]

    def compile_one(obj):
        src = ROOT / obj.replace(".o", ".c")
        asm = not src.exists()
        if asm:
            src = src.with_suffix(".S")
        dst = out / obj
        dst.parent.mkdir(parents=True, exist_ok=True)
        flags = cpu if asm else cflags + inc
        r = subprocess.run([tool("gcc"), *flags, "-c", str(src.relative_to(ROOT)), "-o", str(dst)],
                           cwd=ROOT, capture_output=True, text=True)
        return obj, r.returncode, r.stderr

    failed = False
    with ThreadPoolExecutor(a.jobs) as ex:
        for obj, rc, err in ex.map(compile_one, objs):
            if rc:
                failed = True
                print(f"--- {obj}\n{err}")
    if failed:
        sys.exit(1)

    elf = out / "firmware.elf"
    link = [tool("gcc"), *cflags, "-nostartfiles", "-Wl,-T,firmware.ld", "--specs=nano.specs",
            f"-Wl,-Map={out / 'firmware.map'}"]
    if not lto:
        link.append("-Wl,--gc-sections")
    r = subprocess.run(link + [str(out / o) for o in objs] + ["-o", str(elf)],
                       cwd=ROOT, capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stderr[-6000:])
    binary = out / "firmware.bin"
    subprocess.run([tool("objcopy"), "-O", "binary", str(elf), str(binary)], check=True)
    data = binary.read_bytes()
    (out / "firmware.packed.bin").write_bytes(pack(data, author + " " + a.version))
    size = subprocess.run([tool("size"), str(elf)], capture_output=True, text=True).stdout
    print(size.strip())
    print(f"{a.name}: flash {len(data)} de {FLASH_LIMIT} bytes, libres {FLASH_LIMIT - len(data)}")


if __name__ == "__main__":
    main()
