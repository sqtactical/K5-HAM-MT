// Licensed under the Apache License, Version 2.0
// Niveles de potencia: calculo a partir de la calibracion, y como se guardan en la radio y en la web.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Cpu, loadElf } from "./thumb.mjs";

const elf = loadElf(fs.readFileSync(process.env.POWER_ELF));
const W = new Function(/<script id="core">([\s\S]*?)<\/script>/.exec(fs.readFileSync(new URL("../web/programador.html", import.meta.url), "utf8"))[1] + "; return UVK5;")();
function radio(e) {
  const cpu = new Cpu(elf, (n, c) => { const a = c.r[0] & 0xffff; if (n === 10) c.bytes(c.r[1], c.r[2] & 255).set(e.subarray(a, a + (c.r[2] & 255))); else if (n === 11) { assert.ok(a < 0x1e00, "calibracion"); e.set(c.bytes(c.r[1], 8), a); } });
  cpu.flash.set([0x70, 0x47], 0); // lo no enlazado vuelve sin hacer nada
  return cpu;
}
const NAMES = ["125 mW", "250 mW", "500 mW", "1 W", "2,5 W", "5 W"];

test("seis potencias crecientes, y nunca por encima de la calibracion de fabrica", () => {
  // calibraciones publicadas de radios reales, y una con la banda desigual
  for (const [low, mid, high] of [[[0x32, 0x32, 0x32], [0x64, 0x64, 0x64], [0x8c, 0x8c, 0x8c]], [[0x5f, 0x5f, 0x5f], [0x69, 0x69, 0x69], [0x87, 0x87, 0x87]], [[60, 50, 70], [100, 80, 110], [150, 130, 160]]]) {
    const e = new Uint8Array(8192).fill(0xff); for (let b = 0; b < 7; b++) e.set([...low, ...mid, ...high], 0x1ed0 + b * 16);
    const cpu = radio(e);
    for (let f = 13700000; f <= 59000000; f += 370000) {
      const v = NAMES.map((_, p) => cpu.call("T_Bias", p, f));
      for (let p = 1; p < 6; p++) assert.ok(v[p] > v[p - 1], `${f}: ${v}`);
      assert.ok(v[5] >= Math.min(...high) && v[5] <= Math.max(...high), `${f}: ${v}`);
      if (low[0] === 0x32) assert.deepEqual(v, [10, 15, 19, 28, 87, 140]);
    }
    // en los extremos y en el centro de la banda, justo lo calibrado
    assert.deepEqual([40000001, 43500000, 46999999].map((f) => cpu.call("T_Bias", 5, f)).map((x, i) => Math.abs(x - high[i]) <= 1), [true, true, true]);
  }
});

test("cada canal guarda su potencia, y la web lee y escribe lo mismo", () => {
  const e = new Uint8Array(8192).fill(0xff), cpu = radio(e);
  for (let p = 0; p < 6; p++) for (let bw = 0; bw < 5; bw++) for (const busy of [0, 1]) {
    cpu.call("T_Save", 3, p, bw, busy); assert.equal(cpu.call("T_Load", 3), p | (bw << 8) | (busy << 16));
    const c = W.getChannel(e, 3); assert.equal(c.pow, p); assert.equal(c.bw, bw);
    const b = e[3 * 16 + 12]; W.putChannel(e, 3, c); assert.equal(e[3 * 16 + 12], b);
  }
});

test("los canales de antes conservan su nivel: LOW, MID y HIGH pasan a 500 mW, 2,5 W y 5 W", () => {
  const e = new Uint8Array(8192).fill(0xff), cpu = radio(e); cpu.call("T_Save", 3, 2, 1, 0);
  for (const [old, now] of [[0, 2], [1, 4], [2, 5]]) { e[3 * 16 + 12] = 2 | (old << 2); assert.equal(cpu.call("T_Load", 3) & 255, now); assert.equal(W.getChannel(e, 3).pow, now); }
});

test("la potencia se lee debajo de la banda, tambien al transmitir", () => {
  const cpu = radio(new Uint8Array(8192).fill(0xff)); const draw = (p, tx = 0) => { cpu.call("T_Main", p, tx); return Buffer.from(cpu.bytes(cpu.sym.gFrameBuffer, 7 * 128)); };
  const a = [0, 2, 4].map((p) => draw(p)), tx = [0, 2, 4].map((p) => draw(p, 1)); if (process.env.POWER_SHOT) fs.writeFileSync(process.env.POWER_SHOT, Buffer.concat([...a, tx[2]]));
  const zone = (f, row) => f.subarray(row * 128, row * 128 + 24).toString("hex");
  assert.equal(new Set(a.flatMap((f) => [zone(f, 2), zone(f, 6)])).size, 6, "seis letras distintas"); tx.forEach((f, i) => { assert.equal(zone(f, 2), zone(a[i], 2), "al transmitir, la misma letra"); assert.ok(!f.equals(a[i]), "pero se ve que transmite"); });
  // solo cambia ese hueco, y no toca el texto de al lado
  for (let i = 0; i < 7 * 128; i++) if (a[0][i] !== a[1][i]) { const x = i % 128, y = i >> 7; assert.ok((y === 2 || y === 6) && x < 20, `cambia ${x},${y}`); }
});
