// SPDX-License-Identifier: AGPL-3.0-only
// Pruebas de la web de programacion contra el protocolo serie real (app/uart.c) y el formato
// que lee el modo mensajeria (app/mesh_app.c), ambos ejecutados en el emulador.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { Cpu, loadElf } from "./thumb.mjs";

const html = fs.readFileSync(new URL("../web/programador.html", import.meta.url), "utf8");
const W = new Function(/<script id="core">([\s\S]*?)<\/script>/.exec(html)[1] + "; return UVK5;")();
const rnd = (n) => crypto.getRandomValues(new Uint32Array(n));
const uart = loadElf(fs.readFileSync(process.env.UART_ELF)), app = loadElf(fs.readFileSync(process.env.APP_ELF));

function eepromSvc(e) {
  return (n, c) => {
    const a = c.r[0] & 0xffff;
    if (n === 10) c.bytes(c.r[1], c.r[2] & 255).set(e.subarray(a, a + (c.r[2] & 255)));
    if (n === 11 && !(c.r[2] && a >= 0x1e00)) { assert.equal(a % 8, 0); e.set(c.bytes(c.r[1], 8), a); }
  };
}
// la radio al otro lado del cable
function fakeRadio(e, { drop = 0 } = {}) {
  let out = [], w = 0, k = 0, reboots = 0;
  const ee = eepromSvc(e);
  const cpu = new Cpu(uart, (n, c) => { if (n === 20) out.push(...c.bytes(c.r[0], c.r[1])); else ee(n, c); });
  const dma = new DataView(new ArrayBuffer(32)), view = cpu.view.bind(cpu);
  cpu.view = (a, s, wr) => {
    if (a >>> 0 >= 0x40001100 && a >>> 0 < 0x40001120) return [dma, (a >>> 0) - 0x40001100];
    if (a >>> 0 === 0xe000ed0c) { reboots++; throw new Error("RESET"); }
    return view(a, s, wr);
  };
  return {
    get reboots() { return reboots; },
    async write(b) {
      if (drop && ++k % drop === 0) return;
      for (const x of b) { cpu.bytes(cpu.sym.UART_DMA_Buffer + w, 1)[0] = x; w = (w + 1) % 256; }
      dma.setUint32(16, w, true);
      try { cpu.call("T_Poll"); } catch (err) { if (err.message !== "RESET") throw err; }
    },
    // en trozos irregulares, como un puerto serie de verdad
    async read() { return out.length ? Uint8Array.from(out.splice(0, 1 + (k = (k * 7 + 5) % 61))) : null; },
  };
}
const blank = () => { const e = new Uint8Array(8192).fill(0xff); for (let i = 0x1e00; i < 0x2000; i++) e[i] = i & 255; return e; };

test("lee, escribe solo lo que cambia, comprueba y nunca toca la calibracion", async () => {
  const radio = blank(), io = fakeRadio(radio), link = new W.Link(io);
  assert.equal(await link.hello(), "K5-MESH v0.3");
  const before = await link.readAll(); assert.deepEqual(before, radio);
  const after = before.slice(); W.initMesh(after, rnd); W.putChannel(after, 0, { ...W.blankRecord(), rx: 14550000, off: 0, dir: 0, mod: 0, trx: "", ttx: "C8", bw: 1, pow: 2, sl1: true, sl2: false, name: "Prueba" });
  after.fill(0, 0x1e00);
  const n = await link.writeChanges(before, after); assert.ok(n > 0 && n < 500);
  assert.deepEqual(radio.subarray(0, 0x1e00), after.subarray(0, 0x1e00));
  assert.deepEqual(radio.subarray(0x1e00), blank().subarray(0x1e00));
  await assert.rejects(link.writeBlock(0x1e00, new Uint8Array(8)), /calibraci/);
  await link.reboot(); assert.equal(io.reboots, 1);
});

test("si se pierde algun mensaje, reintenta", async () => {
  const radio = blank(), link = new W.Link(fakeRadio(radio, { drop: 9 })); await link.hello();
  assert.deepEqual(await link.readAll(), radio);
});

test("no pisa una radio que ha cambiado desde la lectura", async () => {
  const radio = blank(), link = new W.Link(fakeRadio(radio)); await link.hello(); const a = await link.readAll(), b = a.slice(); b[0x100] = 1; radio[0x101] = 7;
  await assert.rejects(link.writeChanges(a, b), /ha cambiado/); assert.equal(radio[0x100], 0xff);
});

test("si el cable se corta a medias, se puede volver a escribir", async () => {
  const radio = blank(), link = new W.Link(fakeRadio(radio)); await link.hello(); const a = await link.readAll(), b = a.slice(); b.fill(3, 0x100, 0x140); b.fill(4, 0x400, 0x440); b.fill(5, 0x800, 0x808);
  const real = link.writeBlock.bind(link); let k = 0; link.writeBlock = async (at, d) => { if (++k === 2) { await real(at, d.subarray(0, 24)); throw new Error("cable"); } return real(at, d); };
  await assert.rejects(link.writeChanges(a, b), /cable/); link.writeBlock = real; await link.writeChanges(a, b); assert.deepEqual(radio.subarray(0, 0x1e00), b.subarray(0, 0x1e00));
  radio[0x101] = 9; await assert.rejects(link.writeChanges(a, b), /ha cambiado/, "lo que no es ni lo de antes ni lo nuevo se respeta");
});

test("una lectura de mas de 128 bytes se rechaza", async () => {
  const radio = blank(), link = new W.Link(fakeRadio(radio)); await link.hello(); for (const n of [129, 200, 255]) await assert.rejects(link.readBlock(0, n), /no responde/);
  assert.equal((await link.readBlock(0, 128)).length, 128);
});

test("el firmware entiende la configuracion de malla que escribe la web", () => {
  const e = blank(); W.initMesh(e, rnd); const m = W.getMesh(e), key = crypto.randomBytes(32);
  Object.assign(m, { name: "Ana\xf1", role: 2, hops: 5, modem: 2, power: 3, auto: true, beep: true, freq: 43392500 });
  m.channels[0] = { name: "Familia", on: true, enc: true, phrase: false, key: new Uint8Array(key) }; m.channels[6] = { name: "DoceLetras12", on: true, enc: false, phrase: false, key: new Uint8Array(32) };
  W.putMesh(e, m); assert.deepEqual(W.getMesh(e), m);
  const ee = eepromSvc(e), regs = new Uint16Array(128); let s = 1;
  const cpu = new Cpu(app, (n, c) => { if (n === 12) c.r[0] = (c.r[0] & 255) === 0x65 ? (s = (s * 75 + 74) % 65537) & 511 : 0; else if (n === 13) regs[c.r[0]] = c.r[1]; else ee(n, c); });
  const sys = new DataView(new ArrayBuffer(32)), view = cpu.view.bind(cpu); cpu.view = (a, z, w) => (a >>> 0 >= 0xe000e010 && a >>> 0 < 0xe000e030 ? [sys, (a >>> 0) - 0xe000e010] : view(a, z, w));
  cpu.call("T_Boot", 14550000); cpu.call("T_Enter");
  const g = Buffer.from(cpu.bytes(cpu.sym.gMesh, 24 + 7 * 48));
  assert.equal(g.readUInt32LE(0), m.id); assert.equal(g.toString("latin1", 4, 8), "Ana\xf1"); assert.equal(g[12], 2); assert.equal(g[13], 5); assert.equal(g.readUInt16LE(14), 700);
  assert.deepEqual(g.subarray(24 + 16, 24 + 48), key); assert.equal(g.toString("latin1", 24 + 288, 24 + 300), "DoceLetras12"); assert.equal(g[24 + 12], 3); assert.equal(g[24 + 288 + 12], 1);
  assert.equal(Buffer.from(cpu.bytes(cpu.ld(cpu.sym.gTxVfo, 4), 4)).readUInt32LE(0), 43392500, "usa la frecuencia de la malla");
  assert.equal(new DataView(e.buffer).getUint32(0x1c18, true), 1, "la radio cuenta el arranque");
});

test("una frase da la misma clave en la web y en la radio", () => {
  for (let i = 0; i < 20; i++) { const k = crypto.randomBytes(32), b = crypto.randomBytes(16), c = crypto.createCipheriv("aes-256-ecb", k, null).setAutoPadding(false); assert.deepEqual(Buffer.from(W.aesBlock(W.aesKey(k), b)), c.update(b)); }
  // la radio: se teclea en el canal 1 con las teclas de verdad (modo 123, una pulsacion por cifra)
  const e = blank(), ee = eepromSvc(e); let s = 1;
  const cpu = new Cpu(app, (n, c) => { if (n === 12) c.r[0] = (c.r[0] & 255) === 0x65 ? (s = (s * 75 + 74) % 65537) & 511 : 0; else ee(n, c); });
  const sys = new DataView(new ArrayBuffer(32)), v = cpu.view.bind(cpu); cpu.view = (a, z, w) => (a >>> 0 >= 0xe000e010 && a >>> 0 < 0xe000e030 ? [sys, (a >>> 0) - 0xe000e010] : v(a, z, w));
  cpu.limit = 5e8; const key = (k, long) => { cpu.call("T_Key", k, 1, 0); if (long) { cpu.call("T_Key", k, 1, 1); cpu.call("T_Key", k, 0, 1); } else cpu.call("T_Key", k, 0, 0); };
  cpu.call("T_Boot", 14550000); cpu.call("T_Enter"); key(15); key(10); key(10); key(12); key(12); key(10);
  // enye (6 x4), pausa con la flecha, espacio, y 30 cifras: 32 caracteres justos
  for (let i = 0; i < 4; i++) key(6); key(12); key(0); key(12); let text = "\xf1 "; for (let i = 0; i < 32; i++) { key(i % 10, true); if (text.length < 32) text += i % 10; } key(10);
  assert.equal(text.length, 32); assert.ok(W.phraseOk(text)); assert.equal(e[0x1c2d], 1);
  assert.deepEqual(Buffer.from(e.subarray(0x1c30, 0x1c50)), Buffer.from(W.phraseKey(text)));
  const m = W.getMesh(e); assert.equal(m.channels[0].phrase, true); const copy = e.slice(); W.putMesh(copy, m); assert.deepEqual(copy, e);
  for (const bad of ["", "caf\xe9", "x".repeat(33), "a_b", "\u{1f600}"]) assert.ok(!W.phraseOk(bad));
});

test("canales de radio: ida y vuelta, y lo que no se edita se conserva", () => {
  const e = blank(); assert.equal(W.getChannel(e, 5), null);
  const c = { ...W.blankRecord(), rx: 43887500, off: 760000, dir: 2, mod: 0, trx: "", ttx: "C12", bw: 1, pow: 2, sl1: true, sl2: false, name: "Repe" };
  W.putChannel(e, 5, c); assert.deepEqual(W.getChannel(e, 5), c); assert.equal(e[0xd60 + 5] & 15, 5);
  e[5 * 16 + 13] = 6; e[5 * 16 + 12] |= 0x10; W.putChannel(e, 5, { ...W.getChannel(e, 5), bw: 4, mod: 1, trx: "I103", rx: 11810000 });
  assert.equal(e[5 * 16 + 13], 6); assert.equal(e[5 * 16 + 12] & 0x10, 0x10); assert.equal(W.getChannel(e, 5).bw, 4); assert.equal(W.getChannel(e, 5).trx, "I103"); assert.equal(e[0xd60 + 5] & 15, 1);
  W.putChannel(e, 5, null); assert.deepEqual(e, blank());
});

test("abrir una copia no clona la identidad ni hace retroceder el contador", () => {
  const mine = blank(), other = blank(); W.initMesh(mine, rnd); W.initMesh(other, rnd); new DataView(mine.buffer).setUint32(0x1c18, 900, true); other[0x10] = 5; other[0x1e10] = 99;
  const r = W.restore(mine, other, rnd); assert.equal(W.getMesh(r).id, W.getMesh(mine).id); assert.equal(new DataView(r.buffer).getUint32(0x1c18, true), 900); assert.equal(r[0x10], 5); assert.equal(r[0x1e10], mine[0x1e10]);
  assert.notEqual(W.getMesh(W.restore(blank(), other, rnd)).id, W.getMesh(other).id);
});

test("frecuencias, textos y claves", () => {
  assert.equal(W.parseMHz("433.5"), 43350000); assert.equal(W.parseMHz("446,00625"), 44600625); assert.equal(W.parseMHz("145"), 14500000); assert.ok(Number.isNaN(W.parseMHz("abc")) && Number.isNaN(W.parseMHz("1.2.3")) && Number.isNaN(W.parseMHz("")));
  assert.equal(W.cleanText("Jos\u00e9 \u00d1u \u{1f600}!", 12), "Jose \u00d1u !"); assert.equal(W.fromB64("abc"), null); assert.equal(W.fromB64(W.toB64(new Uint8Array(32).fill(9))).length, 32);
  const src = fs.readFileSync(new URL("../dcs.c", import.meta.url), "utf8"), nums = (n) => new RegExp(n + "\\[\\d+\\] = \\{([\\s\\S]*?)\\};").exec(src)[1].replace(/\/\/.*/g, "").match(/0x[0-9A-F]+|\d+/g).map(Number);
  assert.deepEqual(W.CTCSS, nums("CTCSS_Options")); assert.deepEqual(W.DCS, nums("DCS_Options"));
});
