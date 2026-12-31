// SPDX-License-Identifier: AGPL-3.0-only
// Pruebas del modo mensajeria: teclado, pantallas, EEPROM y modem, con el codigo ARM real.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { K, Radio, savePng } from "./radio.mjs";

const shots = Radio.shots;
const ink = (fb) => fb.reduce((a, b) => a + b.toString(2).replaceAll("0", "").length, 0);

test("primer arranque: identidad propia, canal por defecto y nada fuera de su zona", () => {
  const a = new Radio(undefined, 11), b = new Radio(undefined, 77);
  a.cpu.call("T_Enter"); b.cpu.call("T_Enter");
  assert.equal(a.eeprom.toString("latin1", 0x1c00, 0x1c02), "MS");
  assert.notEqual(a.eeprom.readUInt32LE(0x1c04), b.eeprom.readUInt32LE(0x1c04));
  assert.match(a.eeprom.toString("latin1", 0x1c08, 0x1c10), /^K5-[0-9A-F]{4}/);
  assert.equal(a.eeprom.toString("latin1", 0x1c20, 0x1c27), "Publico");
  const id = a.eeprom.readUInt32LE(0x1c04), boots = a.eeprom.readUInt32LE(0x1c18);
  const again = new Radio(a.eeprom, 5); again.cpu.call("T_Enter");
  assert.equal(again.eeprom.readUInt32LE(0x1c04), id, "conserva la identidad");
  assert.equal(again.eeprom.readUInt32LE(0x1c18), boots + 1, "no reutiliza identificadores de paquete");
  assert.ok(a.eeprom.subarray(0, 0x1c00).every((x) => x === 0xff));
});

test("escribir como en un movil antiguo, con enye, mayusculas y numeros", () => {
  const r = new Radio(); r.cpu.call("T_Enter"); r.key(K.MENU);
  r.type("hola ma\xf1ana"); assert.equal(r.text, "hola ma\xf1ana");
  r.pause(); r.key(5, true); assert.equal(r.text, "hola ma\xf1ana5", "pulsacion larga: numero");
  r.key(K.STAR); r.type("a"); assert.equal(r.text, "hola ma\xf1ana5A");
  r.pause(); r.keys(6, 6, 6, 6); assert.equal(r.text.at(-1), "\xd1");
  r.key(6); assert.equal(r.text.at(-1), "6", "tras las letras, el numero"); r.key(6); assert.equal(r.text.at(-1), "M", "y vuelta a empezar");
  r.key(K.STAR); r.keys(2, 2, 2); assert.equal(r.text.slice(-3), "222", "modo 123");
  r.key(K.F); r.key(K.UP); r.key(K.UP); r.key(K.F); assert.equal(r.text, "hola ma\xf1ana5A22", "borrar en medio");
  r.key(K.F, true); assert.equal(r.text, "");
  for (let i = 0; i < 60; i++) r.key(1); assert.equal(r.text.length, 48);
});

test("enviar y recibir de radio a radio, pasando por los registros del modem", () => {
  const a = new Radio(undefined, 3), b = new Radio(undefined, 9), c = new Radio(undefined, 21);
  for (const r of [a, b, c]) r.cpu.call("T_Enter");
  a.run(8, [b, c]);
  a.key(K.MENU); a.type("nos vemos en el refugio, traed agua"); a.pause(); a.key(K.MENU); a.run(20, [b, c]);
  assert.deepEqual(b.messages.map((m) => m.text), ["nos vemos en el refugio, traed agua"]);
  assert.deepEqual(a.messages.map((m) => [m.mine, m.status]), [[true, 2]]);
  assert.ok(b.beeps > 0); assert.equal(a.text, "");
  // privado: nodos -> primero de la lista
  b.key(K.STAR); b.key(K.DOWN); b.key(K.MENU); b.type("vale"); b.key(K.MENU); b.run(30, [a, c]);
  const got = [a, c].filter((r) => r.messages.some((m) => m.direct && m.text === "vale"));
  assert.equal(got.length, 1, "solo lo ve el destinatario"); assert.equal(b.messages.at(-1).status, 2);
  a.draw("1. Chat"); b.draw("2. Chat con un privado");
});

// dos radios con un canal cifrado (1) y otro abierto (2)
const pair = () => [3, 9].map((seed) => { const r = new Radio(undefined, seed); r.enter(); r.eeprom[0x1c2c] = 3; r.eeprom.fill(7, 0x1c30, 0x1c50); r.eeprom.fill(0, 0x1c50, 0x1c80); r.eeprom.write("Abierto", 0x1c50, "latin1"); r.eeprom[0x1c5c] = 1; r.enter(); return r; });
const ui = (r) => r.cpu.bytes(r.cpu.sym.gMeshUi, 2);
const write = (r, s) => { r.key(K.MENU); r.type(s); r.pause(); r.key(K.MENU); };
test("un mensaje de otro canal avisa, pero nunca cambia el canal en que se escribe", () => {
  const [a, b] = pair(); a.run(20, [b]); const calm = a.draw(); b.key(K.UP); write(b, "hola"); b.run(8, [a]);
  assert.equal(a.messages.at(-1).text, "hola"); assert.equal(a.messages.at(-1).ch, 1); assert.equal(ui(a)[1], 0, "sigue en el cifrado"); assert.notDeepEqual(a.draw("1b. Aviso de otro canal"), calm);
  write(a, "secreto"); assert.equal(a.messages.at(-1).ch, 0); a.run(8, [b]); assert.equal(b.messages.at(-1).ch, 0); assert.ok(a.beeps > 0);
  a.key(K.UP); a.draw(); assert.equal(ui(a)[1], 1); a.key(K.DOWN); assert.deepEqual(a.draw().subarray(64, 128), calm.subarray(64, 128), "visto el mensaje, se quita el aviso");
});

test("un borrador no sale por un canal distinto de aquel en que se empezo", () => {
  const [a, b] = pair(); a.run(20, [b]); a.key(K.MENU); a.type("clave 7"); a.pause(); a.key(K.EXIT); a.key(K.UP); assert.equal(ui(a)[1], 1);
  a.key(K.MENU); assert.equal(ui(a)[1], 0, "vuelve al canal del borrador"); assert.equal(a.text, "clave 7"); a.key(K.MENU); assert.equal(a.messages.at(-1).ch, 0);
  a.key(K.UP); a.key(K.MENU); assert.equal(ui(a)[1], 1, "sin borrador, el canal elegido"); a.draw("3b. Escribir sin cifrar"); a.key(K.EXIT);
  // desde la lista de nodos, igual
  a.key(K.DOWN); a.key(K.MENU); a.type("otro"); a.pause(); a.key(K.EXIT); a.key(K.UP); a.key(K.STAR); a.key(K.DOWN); a.key(K.MENU); assert.equal(ui(a)[1], 0);
});

test("no transmite encima de quien habla: espera hasta 5 minutos y avisa", () => {
  const [a] = pair(); a.run(60); let sent = 0; const w = a.write.bind(a); a.write = (r, v) => { if (r === 0x59 && v & 0x800) sent++; w(r, v); };
  const lost = a.cpu.bytes(a.cpu.sym.g_SquelchLost, 1), calm = a.draw(); lost[0] = 1; write(a, "hola"); a.run(5); const before = a.draw(); a.run(10); assert.notDeepEqual(a.draw("1c. Canal ocupado"), before); a.run(200); assert.equal(sent, 0);
  lost[0] = 0; a.run(3); assert.ok(sent > 0, "sale al quedar libre"); sent = 0; a.run(60); sent = 0; lost[0] = 1; write(a, "otra"); a.run(290); assert.equal(sent, 0); a.run(20); assert.ok(sent > 0, "una interferencia fija no bloquea para siempre"); assert.ok(calm);
});

test("salir con un mensaje pendiente: al volver sale como fallido", () => {
  const [a] = pair(); a.run(20); write(a, "hola"); a.run(1); assert.equal(a.messages.at(-1).status, 1); a.key(K.EXIT); a.enter(); assert.equal(a.messages.at(-1).status, 3);
});

test("tramas de todos los tamanos, cortadas y ruido: el receptor siempre se recupera", () => {
  const a = new Radio(undefined, 3), b = new Radio(undefined, 9); a.cpu.call("T_Enter"); b.cpu.call("T_Enter"); a.run(8, [b]);
  for (let n = 1; n <= 48; n += 1) {
    b.hear(Buffer.from([n * 5]), { cut: 16 }); b.run(0.9);               // sync falso o trama cortada
    a.key(K.MENU); if (n === 1) a.keys(K.STAR, K.STAR); for (let i = 0; i < n; i++) a.key(n % 10); a.key(K.MENU); a.run(6, [b]);
    assert.equal(b.messages.at(-1).text, String(n % 10).repeat(n));
  }
  assert.equal(b.messages.length, 12, "conserva los ultimos 12");
});

for (const [modem, reg72, reg58] of [[0, 3097, 0x0301], [1, 4646, 0x0301], [2, 7227, 0x0301], [3, 12389, 0x3f03], [4, 24778, 0x7309], [5, 24778, 0x0309], [6, 49557, 0x0309], [7, 65044, 0x0309], [255, 1549, 0x0301]])
  test(`modem ${modem}: registros, y mezcla de radios con y sin FEC`, () => {
    const a = new Radio(undefined, 3, { modem, fec: true }), b = new Radio(undefined, 9, { modem, fec: false }); a.enter(); b.enter();
    assert.equal(a.reg[0x72], reg72); assert.equal(a.reg[0x58], reg58); assert.equal(a.reg[0x59] >> 13 & 1, modem === 0 || modem === 255 ? 1 : 0, "mezclador de bits"); a.run(8, [b]);
    for (const [x, y] of [[a, b], [b, a]]) { x.key(K.MENU); x.type("prueba"); x.pause(); x.key(K.MENU); x.run(modem === 255 ? 40 : 12, [y]); assert.equal(y.messages.at(-1).text, "prueba"); assert.equal(x.messages.at(-1).status, 2); }
  });

test("con ruido, la FEC recupera tramas que sin ella se pierden", () => {
  let s = 12345; const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 8) / 2 ** 24;
  const frames = {};
  for (const fec of [false, true]) { const a = new Radio(undefined, 3, { fec }); a.enter(); a.key(K.MENU); a.type("mensaje de prueba con ruido en el canal"); a.pause(); a.key(K.MENU); for (let i = 0; i < 300 && !a.out.some((f) => f.length > 50); i++) a.cpu.call("T_Slice"); frames[fec] = a.out.find((f) => f.length > 50); }
  assert.equal(frames[true].length, frames[false].length + 16);
  const N = 60, rate = (fec, ber) => { let ok = 0; for (let i = 0; i < N; i++) { const b = new Radio(undefined, 9 + i); b.enter(); b.hear(frames[fec], { flip: () => rnd() < ber }); ok += b.messages.length; assert.ok(b.listening); for (const m of b.messages) assert.equal(m.text, "mensaje de prueba con ruido en el canal"); } return Math.round((100 * ok) / N); };
  const r = [0.001, 0.003, 0.005, 0.01, 0.015].map((ber) => [ber, rate(false, ber), rate(true, ber)]);
  for (const [ber, no, si] of r) console.log(`   ${(ber * 100).toFixed(1)}% de bits malos: sin FEC ${no}%, con FEC ${si}%`);
  assert.ok(r[2][2] >= 95 && r[2][1] < 30); assert.ok(r[3][2] >= 65);
});

test("si la radio no permite transmitir ahi, avisa y no se cuelga", () => {
  const r = new Radio(); r.cpu.bytes(r.cpu.sym.gTxAllowed, 1)[0] = 0; r.cpu.call("T_Enter");
  r.key(K.MENU); r.type("hola"); r.pause(); r.key(K.MENU); r.run(60);
  assert.equal(r.out.length, 0); assert.equal(r.messages[0].status, 3);
});

const go = (r, n) => { for (let i = 0; i < n; i++) r.key(K.DOWN); };
const txFreq = (r) => Buffer.from(r.cpu.bytes(r.cpu.ld(r.cpu.sym.gTxVfo, 4), 4)).readUInt32LE(0);
test("ajustes: listas desplegables, nombre, y todo se guarda", () => {
  const r = new Radio(); r.cpu.call("T_Enter"); r.key(K.F); r.draw("5. Ajustes");
  go(r, 2); r.key(K.MENU); go(r, 3); r.key(K.MENU); assert.equal(r.eeprom[0x1c13], 3, "500 mW");
  go(r, 1); r.key(K.MENU); r.draw("5b. Lista de modems"); assert.equal(r.eeprom[0x1c12], 3); go(r, 3); assert.equal(r.eeprom[0x1c12], 3, "sin M no cambia");
  r.key(K.EXIT); assert.equal(r.eeprom[0x1c12], 3); assert.equal(r.reg[0x72], 12389);
  for (const [n, m, reg] of [[4, 7, 65044], [1, 255, 1549], [1, 0, 3097], [6, 6, 49557], [6, 3, 12389]]) { r.key(K.MENU); go(r, n); r.key(K.MENU); assert.equal(r.eeprom[0x1c12], m); assert.equal(r.reg[0x72], reg); assert.ok(r.listening); }
  for (const [m, bps] of [[8, 1200], [254, 1200], [255, 150], [7, 6300]]) { const e = Buffer.from(r.eeprom); e[0x1c12] = m; const x = new Radio(e, 4); x.enter(); assert.equal(x.reg[0x72], { 150: 1549, 1200: 12389, 6300: 65044 }[bps], `al encender con ${m}`); assert.equal(x.eeprom[0x1c12], { 150: 255, 1200: 3, 6300: 7 }[bps]); }
  go(r, 1); r.key(K.MENU); assert.equal(r.eeprom[0x1c03] & 4, 0, "FEC apagada");
  go(r, 1); r.key(K.MENU); r.key(K.F, true); r.type("ana"); r.pause(); r.key(K.MENU); assert.equal(r.eeprom.toString("latin1", 0x1c08, 0x1c10), "ana\0\0\0\0\0");
  go(r, 1); r.key(K.MENU); go(r, 2); r.key(K.MENU); assert.equal(r.eeprom[0x1c10], 2, "ROUTER");
  go(r, 1); r.key(K.MENU); go(r, 1); r.key(K.MENU); assert.equal(r.eeprom[0x1c11], 4); r.key(K.MENU); go(r, 4); r.key(K.MENU); assert.equal(r.eeprom[0x1c11], 1, "da la vuelta de 7 a 1");
  go(r, 2); r.key(K.MENU); assert.equal(r.eeprom[0x1c03] & 1, 1, "autoarranque"); r.draw();
  r.key(K.EXIT); const n = r.cpu.bytes(r.cpu.sym.gReloads, 1)[0]; r.key(K.EXIT); assert.equal(r.cpu.bytes(r.cpu.sym.gReloads, 1)[0], n + 1, "al salir se recupera el VFO"); assert.equal(txFreq(r), 43350000);
});

test("frecuencia: se teclea, se valida y se puede volver a la del VFO", () => {
  const r = new Radio(); r.cpu.call("T_Enter"); r.key(K.F); go(r, 1); const set = (s) => { r.key(K.MENU); r.key(K.F, true); for (const c of s) r.key(c === "." ? K.STAR : +c); };
  const stored = () => r.eeprom.readUInt32LE(0x1c14);
  set("446.00625"); r.draw("5c. Frecuencia"); r.key(K.MENU); assert.equal(stored(), 44600625); assert.equal(txFreq(r), 44600625); assert.ok(r.listening); r.draw();
  for (const bad of ["0", "5", "446..", "700", "9999999999", "4294967296", "13000000", ".", "1300.1"]) { set(bad); r.key(K.MENU); assert.equal(stored(), 44600625, bad); r.key(K.EXIT); assert.equal(txFreq(r), 44600625); }
  for (const [s, f] of [["145", 14500000], ["1300", 130000000], ["18", 1800000], ["433.5", 43350000]]) { set(s); r.key(K.MENU); assert.equal(stored(), f, s); }
  set(""); r.key(K.MENU); assert.equal(stored(), 0); assert.equal(txFreq(r), 43350000);
});

test("canales desde la radio: crear, frase secreta, y hablar solo con quien la tiene", () => {
  const make = (seed, phrase, name = "monte") => { const r = new Radio(undefined, seed); r.cpu.limit = 5e8; r.cpu.call("T_Enter"); r.key(K.F); r.key(K.MENU); go(r, 1); r.key(K.MENU); r.type(name); r.pause(); r.key(K.MENU); go(r, 2); r.key(K.MENU); r.type(phrase); r.pause(); if (seed === 3) r.draw("5f. Frase"); const t = r.cpu.cycles; r.key(K.MENU); r.ms = ((r.cpu.cycles - t) * 1.5) / 48000; return r; };
  const a = make(3, "refugio 7"), b = make(9, "refugio 7"), c = make(20, "refugio 8"); a.draw("5e. Un canal"); a.key(K.EXIT); a.draw("5d. Canales");
  console.log(`   calcular la clave de una frase: unos ${(a.ms / 1000).toFixed(1)} s`); assert.ok(a.ms < 5000);
  assert.equal(a.eeprom.toString("latin1", 0x1c50, 0x1c5c), "monte".padEnd(12, "\0")); assert.equal(a.eeprom[0x1c5c], 3); assert.equal(a.eeprom[0x1c5d], 1);
  const key = Buffer.from(a.eeprom.subarray(0x1c60, 0x1c80)); assert.deepEqual(b.eeprom.subarray(0x1c60, 0x1c80), key); assert.notDeepEqual(c.eeprom.subarray(0x1c60, 0x1c80), key); assert.ok(!a.eeprom.includes("refugio"), "la frase no se guarda");
  for (const r of [a, b, c]) { for (let i = 0; i < 4 && r.cpu.bytes(r.cpu.sym.gMeshUi, 1)[0]; i++) r.key(K.EXIT); }
  a.run(8, [b, c]); a.key(K.UP); a.key(K.MENU); a.type("hola"); a.pause(); a.key(K.MENU); a.run(20, [b, c]);
  assert.equal(b.messages.at(-1)?.text, "hola"); assert.equal(c.messages.length, 0);
  assert.ok(!a.out.some((f) => f.includes("hola")), "va cifrado");
  // no se puede apagar el ultimo canal, ni pisar una clave AES-256 desde la radio
  a.key(K.F); a.key(K.MENU); a.key(K.UP); a.key(K.MENU); a.key(K.MENU); assert.equal(a.eeprom[0x1c2c], 0, "canal 1 apagado"); a.key(K.EXIT); a.key(K.DOWN); a.key(K.MENU); a.key(K.MENU); assert.equal(a.eeprom[0x1c5c] & 1, 1);
  go(a, 2); a.key(K.MENU); a.type("z"); a.key(K.EXIT); assert.deepEqual(a.eeprom.subarray(0x1c60, 0x1c80), key, "EXIT no cambia nada");
  a.key(K.MENU); a.key(K.MENU); assert.equal(a.eeprom[0x1c5c], 1, "vacia = sin cifrar"); assert.equal(a.eeprom[0x1c5d], 0); assert.ok(a.eeprom.subarray(0x1c60, 0x1c80).every((x) => x === 0));
  a.eeprom[0x1c5c] = 3; a.eeprom.fill(7, 0x1c60, 0x1c80); a.cpu.call("T_Enter"); a.key(K.F); a.key(K.MENU); a.key(K.MENU); go(a, 2); a.draw(); a.key(K.MENU); a.key(1); a.key(K.MENU); assert.ok(a.eeprom.subarray(0x1c60, 0x1c80).every((x) => x === 7)); assert.equal(a.eeprom[0x1c5c], 3);
});

test("a mas de 4800 baudios se quitan los filtros de audio, y al salir vuelven", () => {
  const tx = (r) => { const seen = [], w = r.write.bind(r); r.write = (a, v) => { if (a === 0x59 && v & 0x800) seen.push([r.reg[0x2b], r.reg[0x43]]); w(a, v); }; r.run(12); r.write = w; return seen[0]; };
  for (const [modem, rx, sent, bw] of [[7, 0x4700, 7, 0x4928], [6, 0x4000, 5, 0x3628]]) {
    const r = new Radio(undefined, 3, { modem }); r.enter(); r.key(K.EXIT); r.reg[0x2b] = 0x4000; r.reg[0x43] = 0x3628; r.cpu.call("T_Enter"); assert.equal(r.reg[0x2b], rx); assert.equal(r.reg[0x43], bw); assert.deepEqual(tx(r), [sent, bw]); assert.equal(r.reg[0x2b], rx, "tras transmitir"); r.key(K.EXIT); assert.equal(r.reg[0x2b], 0x4000, "al salir");
  }
});

test("PTT no transmite, y el bloqueo de teclado se respeta", () => {
  const r = new Radio(); r.cpu.call("T_Enter"); r.key(K.PTT); assert.equal(r.out.length, 0);
  r.key(K.F, true); r.key(K.MENU); r.type("a"); assert.equal(r.text, ""); r.key(K.F, true); r.key(K.MENU); r.type("a"); assert.equal(r.text, "a");
});

test("pantallas: texto largo, bytes raros y listas llenas sin salirse de memoria", () => {
  const r = new Radio(undefined, 4); r.cpu.call("T_Enter"); r.key(K.MENU); r.type("hola, llego k"); const f1 = r.draw("3. Escribiendo");
  r.pause(); assert.ok(ink(r.draw()) < ink(f1), "el pop-up desaparece al fijar la letra");
  r.key(K.STAR, true); r.draw("4. Chuleta de letras"); r.key(K.EXIT); r.key(K.F, true); r.type("espa\xf1a \xf1"); r.draw("6. Tecla 6 con enye");
  const nodes = r.cpu.bytes(r.cpu.sym.gMeshNodes, 12 * 32);
  for (let i = 0; i < 12; i++) { const n = Buffer.alloc(24); n.writeUInt32LE(0xfffffff0 + i, 0); for (let j = 8; j < 19; j++) n[j] = 0x80 + i * 9 + j; n[20] = i % 3; n[21] = i % 8; n.writeInt16LE(-110, 22); nodes.set(n, i * 32); }
  r.key(K.EXIT); r.key(K.STAR); for (let i = 0; i < 14; i++) { r.key(K.DOWN); r.draw(); }
  const msgs = r.cpu.sym.gMeshMessages; r.cpu.bytes(r.cpu.sym.gMeshMessageCount, 1)[0] = 12;
  for (let i = 0; i < 12; i++) { const m = Buffer.alloc(68, 0xe0 + i); m.writeUInt32LE(0xfffffff0 + i, 4); m[12] = 0; m[13] = 0; m[15] = 1; m[64] = 0; r.cpu.bytes(msgs + i * 68, 68).set(m); }
  r.key(K.EXIT); for (let i = 0; i < 14; i++) { r.draw(); r.key(K.SIDE1); }
  console.log(`   pila maxima usada: ${0x20004000 - r.cpu.minSp} bytes`);
});

test("pantalla de arranque: igual en todas las radios, salvo el nombre del nodo", () => {
  const r = new Radio(); const show = (name) => { r.cpu.call("T_Welcome"); const fb = Buffer.from(r.cpu.bytes(r.cpu.sym.gFrameBuffer, 896)); if (name) shots.push([name, fb]); return fb; };
  const fresh = show(); r.cpu.call("T_Enter"); const a = show("7. Arranque"); assert.ok(ink(a) > 500); assert.ok(ink(a) > ink(fresh)); assert.deepEqual(a.subarray(0, 640), fresh.subarray(0, 640));
  const guard = r.cpu.sym.gFrameBuffer + 896, before = Buffer.from(r.cpu.bytes(guard, 64));
  for (const c of [0, 1, 0x57, 0x7f, 0x80, 0xff]) { r.eeprom.fill(c, 0xeb0, 0xed0); r.eeprom.fill(c, 0x1c08, 0x1c10); assert.deepEqual(show().subarray(0, 640), a.subarray(0, 640)); }
  assert.deepEqual(Buffer.from(r.cpu.bytes(guard, 64)), before);
  if (process.env.SHOTS) fs.writeFileSync(path.join(path.dirname(process.env.SHOTS), "arranque.raw"), a);
});

test("capturas de pantalla", () => {
  if (process.env.SHOTS) savePng(path.resolve(process.env.SHOTS), shots);
});
