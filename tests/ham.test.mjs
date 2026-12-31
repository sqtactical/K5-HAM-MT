// SPDX-License-Identifier: AGPL-3.0-only
// Version para radioaficionados: nada cifrado, indicativo con SSID, telegrafia y analizador.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { K, Radio, savePng } from "./radio.mjs";
import { FAIL, Net, OK } from "./net.mjs";
import { Cpu, loadElf } from "./thumb.mjs";

const hamCore = loadElf(fs.readFileSync(process.env.MESH_HAM_ELF));
const W = new Function(/<script id="core">([\s\S]*?)<\/script>/.exec(fs.readFileSync(new URL("../web/programador.html", import.meta.url), "utf8"))[1] + "; return UVK5;")();
class Ham extends Radio {
  static elf = loadElf(fs.readFileSync(process.env.APP_HAM_ELF));
  static shots = [];
  ms = []; keysDown = []; frames = 0; level = () => 100;
  svc(n, c) {
    if (n === 14) this.ms.push(c.r[0]);
    else if (n === 16) { c.r[0] = this.keysDown.length ? this.keysDown.shift() : 19; }
    else if (n === 17) { if (this.onFrame) this.onFrame(++this.frames); }
    else super.svc(n, c);
  }
  read(r) { if (r === 0x66) return this.scope ? this.level(this.reg[0x38] + this.reg[0x39] * 65536) : 160; if (r === 0x63) return 0; return super.read(r); }
  write(r, v) { if (r === 0x50) this.ms.push(v & 0x8000 ? "off" : "on"); super.write(r, v); }
  static with(call, seed) { const r = new Ham(undefined, seed); r.cpu.call("T_Enter"); r.key(K.MENU); r.typeCall(call); r.key(K.MENU); r.key(K.EXIT); return r; }
  typeCall(s) { for (const ch of s) { if (/\d/.test(ch)) this.key(+ch, true); else this.type(ch.toLowerCase()); this.pause(); } }
}
// como ve una radio a otra
const nameOf = (r, other) => { for (let i = 0; i < 12; i++) { const n = Buffer.from(r.cpu.bytes(r.cpu.sym.gMeshNodes + i * 32, 32)); if (n.readUInt32LE(0) === other.eeprom.readUInt32LE(0x1c04)) return n.toString("latin1", 8, 20).split("\0")[0]; } };
const plainChannels = [{ name: "Publico" }];
// pone en fila radios HAM (h) y normales (n): cada una solo oye a sus vecinas
const chain = (kinds) => { const net = new Net(kinds.length, [...kinds].slice(1).map((_, i) => [i, i + 1]), { nodes: [...kinds].map((k, i) => (k === "h" ? { elf: hamCore, channels: plainChannels, call: "EA1AB" + "CDEFGH"[i], ssid: 0 } : { channels: plainChannels })) }); net.run(90); return net; };
const texts = (n) => n.inbox.map((m) => m.text);

test("HAM: el binario no lleva cifrado", () => {
  for (const e of [hamCore, Ham.elf]) for (const s of ["AES256_CTR", "sign", "crypt", "phrase_key", "init_sbox"]) assert.equal(e.symbols?.[s] ?? undefined, undefined, s);
  for (const f of [process.env.MESH_HAM_ELF, process.env.APP_HAM_ELF]) { const b = fs.readFileSync(f); for (const s of ["AES256_CTR", "phrase_key", "init_sbox"]) assert.ok(!b.includes(s), s); }
  assert.ok(fs.readFileSync(process.env.MESH_ELF).includes("AES256_CTR"), "la otra version si, para que la prueba valga");
});

test("HAM: el indicativo va en claro, y nada de lo que transmite va cifrado", () => {
  const net = chain("hh"); const a = net.nodes[0].send("CQ CQ"); net.run(15); assert.deepEqual(texts(net.nodes[1]), ["CQ CQ"]); assert.equal(net.nodes[0].status[a], OK);
  assert.equal(net.nodes[1].names()[0x1000].name, "EA1ABC"); assert.ok(net.log.some((x) => x.frame.includes("EA1ABC")));
  for (const x of net.log) assert.ok(x.frame[17] === 8 && x.frame[19] === 0x12);
});

test("HAM y normal son dos mallas: ni se leen, ni se confirman, ni se reenvian", () => {
  for (const kinds of ["hn", "nh", "hhh", "nnn", "nhn", "hnh", "nhh", "hhn", "nnh", "hnnh"]) {
    const net = chain(kinds), first = kinds[0], reach = [...kinds].findIndex((k) => k !== first);
    net.nodes[0].send("prueba"); net.nodes[0].send("privado", 0x1001); net.run(150);
    [...kinds].forEach((k, i) => { if (i) assert.deepEqual(texts(net.nodes[i]).includes("prueba"), reach < 0 || i < reach, `${kinds}: radio ${i}`); });
    assert.equal(Object.values(net.nodes[0].status).at(-1), kinds[1] === first ? OK : FAIL, kinds + ": confirmacion del privado");
    net.nodes.forEach((n, i) => { for (const f of n.sent) { assert.equal(kinds[(f[5] | (f[6] << 8)) - 0x1000], kinds[i], kinds + ": no lleva trafico de la otra malla"); assert.equal(!!(f[13] & 16), kinds[i] === "h"); } for (const id of Object.keys(n.names())) assert.equal(kinds[id - 0x1000], kinds[i], kinds + ": no aparece en la lista de nodos"); });
  }
  const h = Ham.with("ea1abc", 3), r = new Radio(undefined, 9); r.enter();
  assert.notDeepEqual([h.reg[0x5a], h.reg[0x5b]], [r.reg[0x5a], r.reg[0x5b]], "sync distinto: el chip no recibe lo de la otra");
});

test("HAM: se identifica al menos cada 10 minutos", () => {
  const net = new Net(1, [], { nodes: [{ elf: hamCore, channels: plainChannels, call: "EA1ABC", ssid: 7 }] }); net.run(3700);
  const t = net.log.filter((x) => x.frame.includes("EA1ABC-7")).map((x) => x.t / 100); assert.ok(t.length >= 6);
  for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] <= 600, `${t[i] - t[i - 1]} s`);
});

test("HAM: con la cola siempre llena tambien se identifica a tiempo", () => {
  for (const bps of [150, 1200]) {
    const net = new Net(1, [], { bps, nodes: [{ elf: hamCore, channels: plainChannels, call: "EA1ABC", ssid: 7 }] }), n = net.nodes[0]; let full = 0;
    for (let i = 0; i < 1300; i++) { if (n.send("x".repeat(48), 0x7777) === 0) full++; net.run(2); }
    const t = net.log.filter((x) => x.frame.includes("EA1ABC-7")).map((x) => x.t / 100); assert.ok(full > 500, "la cola estaba llena"); assert.ok(t.length >= 5 && 2600 - t.at(-1) <= 600);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] <= 600, `${bps}: ${t[i] - t[i - 1]} s`);
  }
});

test("HAM: sin indicativo no transmite nada; al escribir, primero lo pide", () => {
  const r = new Ham(undefined, 5), b = Ham.with("ea2xyz", 9); r.cpu.call("T_Enter"); r.run(40, [b]); assert.equal(r.out.length, 0); assert.equal(b.messages.length, 0);
  let sent = 0; const w = r.write.bind(r); r.write = (a, v) => { if (a === 0x59 && v & 0x800) sent++; w(a, v); };
  r.run(60); assert.equal(sent, 0);
  r.key(K.MENU); assert.equal(r.text, ""); for (const bad of ["ab", "k5-1", "abcd", "1234", "ea1abc-16", "ea1abc-"]) { r.key(K.F, true); r.typeCall(bad); r.key(K.MENU); assert.equal(r.text.toUpperCase(), bad.toUpperCase(), bad); }
  r.key(K.F, true); r.typeCall("ea1abc-7"); r.draw("2. Indicativo"); r.key(K.MENU); assert.equal(r.eeprom.toString("latin1", 0x1c08, 0x1c10), "EA1ABC\0\0"); assert.equal(r.eeprom[0x1c1c], 7);
  r.key(K.EXIT); r.run(5, [b]); assert.ok(sent > 0, "se presenta enseguida"); r.run(40, [b]); assert.equal(nameOf(b, r), "EA1ABC-7"); assert.equal(nameOf(r, b), "EA2XYZ"); r.key(K.F); r.draw("3. Ajustes");
  const again = new Ham(r.eeprom, 8); again.cpu.call("T_Enter"); again.key(K.F); assert.deepEqual(again.draw().subarray(640), r.draw().subarray(640)); assert.equal(again.eeprom[0x1c1c], 7);
  r.cpu.call("T_Welcome"); Ham.shots.push(["8. Arranque", Buffer.from(r.cpu.bytes(r.cpu.sym.gFrameBuffer, 896))]);
});

test("HAM: charla entre dos radios, sin frases rapidas", () => {
  const a = Ham.with("ea1abc-7", 3), b = Ham.with("ea2xyz-15", 9); a.run(40, [b]); assert.equal(nameOf(a, b), "EA2XYZ-15"); assert.equal(nameOf(b, a), "EA1ABC-7");
  a.key(K.MENU); a.key(K.SIDE1); assert.equal(a.text, "", "la tecla lateral ya no escribe nada"); a.type("cq cq"); a.pause(); a.key(K.MENU); a.run(20, [b]); assert.equal(b.messages.at(-1).text, "CQ CQ");
  b.key(K.STAR); b.draw("5. Nodos"); b.key(K.DOWN); b.key(K.MENU); b.type("te oigo"); b.pause(); b.key(K.MENU); b.run(25, [a]);
  assert.equal(a.messages.at(-1).text, "TE OIGO"); assert.ok(a.messages.at(-1).direct); a.draw("1. Chat");
});

test("HAM: los canales cifrados de la otra version no se usan ni se borran", () => {
  const r = new Radio(undefined, 3); r.cpu.call("T_Enter"); r.eeprom[0x1c2c] = 3; r.eeprom.fill(9, 0x1c30, 0x1c50); r.eeprom.write("EA1ABC-7", 0x1c08, "latin1"); const before = Buffer.from(r.eeprom.subarray(0x1c20, 0x1d70));
  const h = new Ham(r.eeprom, 4), b = Ham.with("ea2xyz", 9); h.cpu.call("T_Enter"); assert.deepEqual(h.eeprom.subarray(0x1c20, 0x1d70), before); assert.equal(h.eeprom[0x1c1c], 7, "separa el SSID");
  h.run(20, [b]); h.key(K.MENU); h.type("hola"); h.pause(); h.key(K.MENU); h.run(20, [b]); assert.equal(b.messages.at(-1).text, "hola"); assert.deepEqual(h.eeprom.subarray(0x1c20, 0x1d70), before);
  h.key(K.F); h.key(K.MENU); h.draw("6. Canales"); h.key(K.MENU); h.draw(); assert.equal(h.cpu.bytes(h.cpu.sym.gMeshUi, 1)[0], 5);
});

const MORSE = { ".-": "A", "-...": "B", "-.-.": "C", "-..": "D", ".": "E", "..-.": "F", "--.": "G", "....": "H", "..": "I", ".---": "J", "-.-": "K", ".-..": "L", "--": "M", "-.": "N", "---": "O", ".--.": "P", "--.-": "Q", ".-.": "R", "...": "S", "-": "T", "..-": "U", "...-": "V", ".--": "W", "-..-": "X", "-.--": "Y", "--..": "Z", "-----": "0", ".----": "1", "..---": "2", "...--": "3", "....-": "4", ".....": "5", "-....": "6", "--...": "7", "---..": "8", "----.": "9", "-..-.": "/" };
// Una radio con manipulador: press(t) da los contactos cerrados (1 PTT, 2 datos, 4 lateral de arriba, 8 flecha abajo) en el ms t. Mide lo que sale al aire
const FM = 0, USB = 2, PTT = 1, PADDLE = 2, REV = 3;
class Keyed extends Ham {
  t = 0; ra = []; pa = false; bias = 0; tone = false; press = () => 0;
  constructor(...a) { super(...a); const port = new DataView(new ArrayBuffer(4096)); port.setUint32(0, 1 << 28, true); this.port = port; const v = this.cpu.view; this.cpu.view = (a, s, w) => (a >>> 12 === 0x400b0 ? [port, a & 0xfff] : v(a, s, w)); this.pins(); }
  get dahIsInput() { return this.port.getUint32(0, true) >>> 28 === 0; }
  pins() { const c = this.press(this.t); this.cpu.st(0x40061000, 4, c & 1 ? 0 : 32); const row = this.cpu.ld(0x40060000, 4) & 0x1000; this.cpu.st(0x40060000, 4, row | (this.dahIsInput && c & 2 ? 0 : 128) | (c & 4 || (c & 8 && !row) ? 0 : 8)); }
  svc(n, c) {
    if (n === 18) { this.advance(c.r[0] / 1000); } else if (n === 14) this.advance(c.r[0]);
    else if (n === 19) { if (c.r[0] === 1) { this.pa = !!(c.r[1] & 255); this.edge(); } } else if (n === 20) { this.bias = c.r[0] & 255; this.edge(); } else super.svc(n, c);
  }
  write(r, v) { super.write(r, v); if (r === 0x50) { this.tone = !(v & 0x8000); this.edge(); } }
  advance(ms) { this.t += ms; if (this.timeoutAt && this.t > this.timeoutAt) this.cpu.st(this.cpu.sym.gTxTimeoutReached, 1, 1); this.pins(); assert.ok(this.t < 200000, "se queda transmitiendo"); }
  // en CW cuenta la portadora; en MCW, el tono
  edge() { const on = this.carrier ? this.pa && this.bias >= 50 : this.tone; if (on !== this.on) { this.on = on; this.ra.push([on, this.t]); } }
  // sesion: el bucle principal llama cada 10 ms
  go(mode, wpm, mod, press, until) {
    this.cpu.call("T_CwSetup", mode, wpm, mod); this.carrier = mod === USB; this.t = 0; this.on = false; this.pa = false; this.bias = 0; this.ra = []; this.press = press; this.overs = 0; this.polls = [];
    while (this.t < until) { const t0 = this.t; this.pins(); const r = this.cpu.call("T_CwPoll"); this.polls.push(r); if (this.t - t0 > 5) this.overs++; else this.t = t0 + 10; assert.ok(!this.on, "no queda la tecla bajada"); assert.ok(!this.dahIsInput, "el pin de datos vuelve a ser salida"); }
    return this;
  }
  get marks() { const o = []; for (let i = 0; i + 1 < this.ra.length; i += 2) o.push({ at: this.ra[i][1], ms: this.ra[i + 1][1] - this.ra[i][1] }); return o; }
  static text(r, dot) { let out = "", sym = "", end = 0; for (const m of r.marks) { const gap = m.at - end; if (sym && gap > 2 * dot) { out += MORSE[sym] ?? "?"; sym = ""; if (gap > 5 * dot) out += " "; } sym += m.ms > 2 * dot ? "-" : "."; end = m.at + m.ms; } return out + (sym ? MORSE[sym] ?? "?" : ""); }
}
const CODE = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
// un operador con manipulador vertical
function hand(text, dot, from = 100) { const on = []; let t = from; for (const ch of text) { if (ch === " ") { t += 4 * dot; continue; } for (const e of CODE[ch]) { const d = e === "." ? dot : 3 * dot; on.push([t, t + d]); t += d + dot; } t += 2 * dot; } return Object.assign((x) => (on.some(([a, b]) => x >= a && x < b) ? 1 : 0), { end: t }); }
const near = (a, b, tol, why) => assert.ok(Math.abs(a - b) <= tol, `${why}: ${a} en vez de ${b}`);

test("HAM: con el PTT como manipulador sale lo que se teclea, en MCW y en CW", () => {
  for (const mod of [FM, USB]) for (const [wpm, dot] of [[12, 100], [15, 80], [25, 48]]) {
    const text = "CQ DE EA1ABC/P 73", h = hand(text, dot), r = new Keyed(undefined, 5).go(PTT, wpm, mod, h, h.end + 2000);
    assert.equal(Keyed.text(r, dot), text, `${mod} ${wpm}`); assert.equal(r.overs, 1, "una sola transmision, sin cortes entre letras");
  }
});

test("HAM: paddle yambico: puntos, rayas, alternancia y memoria", () => {
  const dot = 60, run = (press, mode = PADDLE, mod = FM) => new Keyed(undefined, 5).go(mode, 20, mod, press, 4000);
  const sym = (r) => r.marks.map((m) => (m.ms > 2 * dot ? "-" : ".")).join("");
  const win = (c, a, b) => (t) => (t >= a && t < b ? c : 0);
  for (const mod of [FM, USB]) {
    const d = run(win(1, 100, 600), PADDLE, mod), h = run(win(2, 100, 900), PADDLE, mod); assert.match(sym(d), /^\.{3,5}$/); assert.match(sym(h), /^-{3,4}$/);
    for (const m of d.marks) near(m.ms, dot, 3, "punto"); for (const m of h.marks) near(m.ms, 3 * dot, 6, "raya");
    for (const x of [d, h]) for (let i = 1; i < x.marks.length; i++) near(x.marks[i].at - x.marks[i - 1].at - x.marks[i - 1].ms, dot, 6, "hueco");
  }
  // velocidad: 20 palabras por minuto son 60 ms por punto, tambien con las rampas de la portadora
  for (const mod of [FM, USB]) for (const [wpm, d] of [[5, 240], [20, 60], [40, 30]]) { const m = new Keyed(undefined, 5).go(PADDLE, wpm, mod, win(1, 100, 4000), 9000).marks; near((m.at(-1).at - m[0].at) / (m.length - 1), 2 * d, 0.02 * 2 * d, `ritmo a ${wpm}`); }
  assert.match(sym(run((t) => (t < 100 || t > 900 ? 0 : 3))), /^(\.-)+\.?$/, "las dos: alterna empezando por punto");
  assert.match(sym(run((t) => (t < 100 || t > 900 ? 0 : t < 130 ? 2 : 3))), /^(-\.)+-?$/, "empieza por la primera que se cerro");
  // un toque corto en la contraria a mitad de una raya no se pierde: N
  { const base = run(win(2, 100, 250)); const at = base.marks[0].at; assert.equal(sym(run((t) => (t >= 100 && t < at + 20 ? 2 : t >= at + 60 && t < at + 80 ? 1 : 0))), "-."); }
  assert.match(sym(run(win(1, 100, 700), REV)), /^-+$/, "palancas cambiadas"); assert.match(sym(run(win(2, 100, 700), REV)), /^\.+$/);
  assert.equal(sym(run(win(1, 100, 110))), ".", "un toque muy corto da un punto entero");
  assert.equal(run(win(2, 100, 700), PTT).marks.length, 0, "con el PTT, el otro contacto no cuenta");
});

test("HAM: sin paddle externo, PTT da puntos y la tecla de debajo rayas", () => {
  const sym = (press, mode = PADDLE) => new Keyed(undefined, 5).go(mode, 20, FM, press, 4000).marks.map((m) => (m.ms > 120 ? "-" : ".")).join(""), win = (c, a, b) => (t) => (t >= a && t < b ? c : 0);
  assert.match(sym(win(1, 100, 600)), /^\.{3,5}$/); assert.match(sym(win(4, 100, 900)), /^-{3,4}$/); assert.match(sym(win(5, 100, 900)), /^(\.-)+\.?$/, "las dos: alterna");
  assert.match(sym(win(1, 100, 700), REV), /^-+$/); assert.match(sym(win(4, 100, 700), REV), /^\.+$/, "cambiadas");
  assert.equal(sym(win(4, 100, 700), PTT), "", "con el PTT solo, la lateral sigue siendo la de siempre"); assert.equal(sym(win(4, 100, 700), 0), ""); assert.equal(sym(win(8, 100, 700)), "", "la flecha comparte columna, pero no cuenta");
});

test("HAM: en CW va la portadora limpia y en MCW el tono; al acabar todo queda como estaba", () => {
  for (const mod of [FM, USB]) {
    const r = new Keyed(undefined, 5); r.reg[0x40] = 0x34d0; let dev = [], idleCarrier = 0; const w = r.write.bind(r); r.write = (a, v) => { w(a, v); if (a === 0x50 && !(v & 0x8000)) dev.push(r.reg[0x40]); };
    const s = r.svc.bind(r); r.svc = (n, c) => { s(n, c); if (n === 18 && mod === USB && r.marks.length && !r.on && r.pa) idleCarrier++; };
    r.go(PADDLE, 20, mod, (t) => (t >= 100 && t < 900 ? 1 : 0), 4000); assert.ok(dev.length > 3);
    assert.ok(dev.every((d) => d === (mod === USB ? 0 : 0x34d0)), "desviacion"); assert.equal(r.reg[0x71], 7227, "700 Hz"); assert.ok(idleCarrier < 40, "sin portadora entre signos, salvo las rampas");
    assert.equal(r.reg[0x40], 0x34d0); assert.equal(r.reg[0x70], 0); assert.equal(r.cpu.ld(r.cpu.sym.gCurrentFunction, 1), 0); assert.equal(r.cpu.ld(r.cpu.sym.gCwKeying, 1), 0);
  }
});

test("HAM: el manipulador no transmite cuando no debe", () => {
  const down = (t) => (t >= 100 ? 1 : 0);
  // apagado, otra pantalla o cable de programacion: el PTT sigue siendo el de siempre
  assert.ok(new Keyed(undefined, 5).go(0, 20, FM, down, 500).polls.every((x) => !x));
  for (const [sym, v] of [["gScreenToDisplay", 2], ["gSerialConfigCountDown_500ms", 12], ["gPttIsPressed", 1], ["gScanStateDir", 1], ["gDTMF_InputMode", 1]]) { const r = new Keyed(undefined, 5); r.press = () => 1; r.cpu.call("T_CwSetup", PADDLE, 20, FM); r.cpu.st(r.cpu.sym[sym], 1, v); r.pins(); assert.equal(r.cpu.call("T_CwPoll"), 0, sym); assert.equal(r.ra.length, 0, sym); }
  // frecuencia no permitida: ni un signo, y no insiste hasta soltar
  { const r = new Keyed(undefined, 5); r.cpu.st(r.cpu.sym.gTxAllowed, 1, 0); r.go(PTT, 20, FM, down, 800); assert.equal(r.marks.length, 0); assert.equal(r.polls.at(-1), 1); }
  // contacto pegado (por ejemplo, una clavija mono): corta al llegar al tiempo maximo y no vuelve
  for (const mode of [PTT, PADDLE]) { const r = new Keyed(undefined, 5); r.timeoutAt = 30000; const p = (t) => (t < 100 ? 0 : t < 40000 ? 1 : 0); r.go(mode, 20, FM, p, 39000); assert.equal(r.overs, 1); assert.ok(r.ra.at(-1)[1] < 30200); }
});

test("HAM: la tecla lateral apaga y enciende el modo CW sin perder el elegido", () => {
  const r = new Keyed(undefined, 5); r.cpu.call("T_CwSetup", 0, 20, FM); const tog = () => r.cpu.call("T_CwToggle");
  assert.equal(tog(), 1 | (PTT << 8), "sin elegir nada, el PTT"); r.cpu.call("T_CwSetup", REV, 20, FM); assert.equal(tog(), REV << 8); assert.equal(tog(), 1 | (REV << 8)); tog(); r.cpu.call("T_CwSetup", PADDLE, 20, FM); assert.equal(tog(), PADDLE << 8, "elegirlo en el menu lo enciende");
});

test("HAM: en USB con CW se escucha 700 Hz por debajo, y solo el manipulador transmite", () => {
  const cpu = new Cpu(loadElf(fs.readFileSync(process.env.POWER_HAM_ELF)), () => {}); cpu.flash.set([0x70, 0x47], 0);
  const io = new DataView(new ArrayBuffer(1 << 20)), v = cpu.view.bind(cpu); cpu.view = (a, s, w) => (a >>> 20 === 0x400 ? [io, a & 0xfffff] : v(a, s, w));
  for (const [mod, mode, f] of [[USB, PTT, 43349930], [USB, 0, 43350000], [FM, PTT, 43350000], [1, PTT, 43350000]]) assert.equal(cpu.call("T_RxFreq", mod, mode), f, `${mod} ${mode}`);
  for (const [mod, keying, ok] of [[FM, 0, 1], [FM, 1, 1], [USB, 1, 1], [USB, 0, 0], [1, 1, 0]]) assert.equal(cpu.call("T_MayTx", mod, keying), ok, `${mod} ${keying}`);
});

test("HAM: el analizador encuentra la senal, se mueve y sintoniza", () => {
  const r = Ham.with("EA1ABC", 5); r.key(K.EXIT); r.scope = true; const seen = new Set(); const sig = 43357500; r.level = (f) => { seen.add(f); return 100 + (Math.abs(f - sig) < 700 ? 90 : 0) + (Math.abs(f - sig + 150000) < 700 ? 40 : 0) + (f % 7); };
  const f = () => Buffer.from(r.cpu.bytes(r.cpu.ld(r.cpu.sym.gTxVfo, 4), 4)).readUInt32LE(0), none = (n) => Array(n).fill(19);
  r.keysDown = [5, 5, 5, ...none(20), K.EXIT]; r.onFrame = (n) => { if (n === 1) Ham.shots.push(["7. Analizador", Buffer.from(r.cpu.bytes(r.cpu.sym.gFrameBuffer, 896))]); };
  r.cpu.call("T_Scope"); assert.equal(f(), 43350000, "EXIT no cambia nada"); assert.ok(r.frames >= 2); assert.equal(Math.min(...seen), 43350000 - 32 * 1250); assert.equal(Math.max(...seen), 43350000 + 31 * 1250);
  r.keysDown = [...none(9), K.MENU]; r.cpu.call("T_Scope"); assert.equal(f(), sig, "MENU sintoniza el maximo");
  // mover y cambiar de paso, con todas las teclas sin salirse de rango ni colgarse
  seen.clear(); r.keysDown = [K.UP, 19, K.STAR, 19, K.DOWN, 19, K.STAR, 19, ...none(8), K.EXIT]; r.cpu.call("T_Scope"); assert.ok(Math.max(...seen) > sig + 31 * 1250 && Math.max(...seen) <= 130000000);
  for (const edge of [1800000, 130000000]) { const v = Buffer.alloc(4); v.writeUInt32LE(edge); r.cpu.bytes(r.cpu.ld(r.cpu.sym.gTxVfo, 4), 4).set(v); r.keysDown = [K.UP, 19, K.UP, 19, K.DOWN, 19, K.DOWN, 19, K.DOWN, 19, K.EXIT]; r.cpu.call("T_Scope"); }
  // nivel que no se asienta nunca: no se queda colgado
  const read = r.read.bind(r); r.read = (a) => (a === 0x63 ? 255 : read(a)); r.keysDown = [...none(3), K.EXIT]; r.cpu.call("T_Scope");
});

test("HAM: la web valida, guarda y lee el indicativo como la radio", () => {
  for (const [s, ok] of [["ea1abc-7", ["EA1ABC", 7]], ["EA1ABC", ["EA1ABC", 0]], ["ea1abc-15", ["EA1ABC", 15]], ["DL/G0KM", ["DL/G0KM", 0]], ["ea1abc-16", null], ["K5-8944", null], ["ABC", null], ["123", null], ["EA1ABCDEF", null], ["EA1-", null], ["EA1Ñ", null]]) { const p = W.parseCall(s); assert.deepEqual(p && [p.call, p.ssid], ok, s); }
  const r = Ham.with("ea1abc-12", 5), m = W.getMesh(r.eeprom, true); assert.equal(m.name, "EA1ABC-12"); const e = Buffer.from(r.eeprom); W.putMesh(e, m, true); assert.deepEqual(e, r.eeprom);
  m.name = "EA2XYZ-3"; W.putMesh(e, m, true); const h = new Ham(e, 7); h.cpu.call("T_Enter"); h.key(K.F); h.key(K.MENU); assert.equal(W.getMesh(h.eeprom, true).name, "EA2XYZ-3");
  const x = new Uint8Array(8192).fill(0xff); W.initMesh(x, (n) => new Uint32Array(n).fill(77)); assert.equal(W.getMesh(x, true).name, "");
});

test("HAM: capturas de pantalla", () => { if (process.env.SHOTS_HAM) savePng(path.resolve(process.env.SHOTS_HAM), Ham.shots); });
