// Licensed under the Apache License, Version 2.0
// Pruebas de la correccion de errores, con el codigo ARM real.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { Cpu, loadElf } from "./thumb.mjs";

const cpu = new Cpu(loadElf(fs.readFileSync(process.env.MESH_ELF)), () => {});
const buf = (n) => cpu.bytes(cpu.sym.gBuffer, n);
const encode = (d) => { buf(256).fill(0); buf(d.length).set(d); cpu.call("T_FecEncode", d.length); return Buffer.from(buf(d.length + 16)); };
const decode = (c) => { buf(c.length).set(c); const ok = cpu.call("T_FecDecode", c.length) & 255; return [!!ok, Buffer.from(buf(c.length))]; };
const spoil = (c, n, start) => { const o = Buffer.from(c), at = new Set(); while (at.size < n) at.add(start !== undefined ? (start + at.size) % c.length : crypto.randomInt(c.length)); for (const i of at) o[i] ^= crypto.randomInt(1, 256); return o; };

test("la paridad anula el polinomio en las 16 raices (comprobacion independiente)", () => {
  const mul = (a, b) => { let r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 128 ? 0x11d : 0); } return r; };
  for (let k = 0; k < 20; k++) { const c = encode(crypto.randomBytes(24 + (k % 7) * 8)); let root = 1; for (let i = 0; i < 16; i++) { let x = 0; for (const b of c) x = mul(x, root) ^ b; assert.equal(x, 0); root = mul(root, 2); } }
});

test("corrige de 0 a 8 bytes, sueltos o en rafaga, en todos los tamanos", () => {
  for (let len = 24; len <= 80; len += 8) for (let n = 0; n <= 8; n++) for (let k = 0; k < 12; k++) {
    const c = encode(crypto.randomBytes(len)); const [ok, d] = decode(spoil(c, n, k % 3 ? undefined : crypto.randomInt(c.length)));
    assert.ok(ok, `${n} errores en ${len}`); assert.deepEqual(d, c);
  }
});

test("con 9 o mas errores no se inventa datos", () => {
  let wrong = 0; for (let k = 0; k < 1500; k++) { const c = encode(crypto.randomBytes(56)); if (decode(spoil(c, 9 + (k % 12)))[0]) wrong++; }
  assert.ok(wrong <= 2, `${wrong} falsas correcciones de 1500 (el CRC las descarta despues)`);
});

test("da tiempo a descodificar antes de que se llene el FIFO a 4800 baudios", () => {
  let worst = 0; for (let k = 0; k < 200; k++) { const c = spoil(encode(crypto.randomBytes(80)), k % 12); const t = cpu.cycles; decode(c); worst = Math.max(worst, cpu.cycles - t); }
  const ms = (worst * 1.5) / 48000; // el emulador cuenta instrucciones; el M0 gasta unos 1,5 ciclos en cada una
  console.log(`   peor caso: ${worst} instrucciones, unos ${ms.toFixed(1)} ms`);
  assert.ok(ms < 10, "4 palabras de margen son 13 ms, y a esa velocidad se atiende sin esperar");
});
