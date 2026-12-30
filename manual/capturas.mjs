// Licensed under the Apache License, Version 2.0
// Maneja el firmware en el emulador y guarda cada pantalla del manual en JSON (128 x 64, filas de 0 y 1).
import fs from "node:fs";
import { K, Radio } from "../tests/radio.mjs";
import { Cpu, loadElf } from "../tests/thumb.mjs";

const W = new Function(/<script id="core">([\s\S]*?)<\/script>/.exec(fs.readFileSync(new URL("../web/programador.html", import.meta.url), "utf8"))[1] + "; return UVK5;")();
const out = {};
const T = process.env.IDIOMA === "en"
  ? { ana: "Ann", luis: "Luke", eva: "Eve", rpt: "RPTR", canal: "hills", m1: "leaving at 9", m2: "ok, bringing water", m3: "i have the map", m4: "perfect", priv: "picking you up", gracias: "thanks", editor: "will be back", frase: "lynx table 4 blue train", cq: "you are 5 9" }
  : { ana: "Ana", luis: "Luis", eva: "Eva", rpt: "REPE", canal: "monte", m1: "salimos a las 9", m2: "vale, llevo agua", m3: "yo el mapa", m4: "perfecto", priv: "te recojo yo", gracias: "gracias", editor: "hola, llego k", frase: "lince mesa 4 tren azul", cq: "te oigo 5 9" };
const buffer = (cpu, name, n) => Buffer.from(cpu.bytes(cpu.sym[name], n));
function save(name, status, frame) {
  const fb = Buffer.concat([status, frame]), rows = [];
  for (let y = 0; y < 64; y++) { let s = ""; for (let x = 0; x < 128; x++) s += (fb[(y >> 3) * 128 + x] >> (y & 7)) & 1; rows.push(s); }
  out[name] = rows;
}

// ---------------------------------------------------------------- radio
const elf = { false: loadElf(fs.readFileSync(process.env.CAP_ELF)), true: loadElf(fs.readFileSync(process.env.CAP_HAM_ELF)) };
const FOREGROUND = 0, TRANSMIT = 1;
function radio(ham, setup, { fn = FOREGROUND, fkey = 0 } = {}) {
  const e = new Uint8Array(8192).fill(0xff); setup?.(e);
  const cpu = new Cpu(elf[ham], (n, c) => { const a = c.r[0] & 0xffff, len = c.r[2] & 255; if (n === 10) c.bytes(c.r[1], len).set(e.subarray(a, a + len)); });
  cpu.flash.set([0x70, 0x47], 0); const io = new DataView(new ArrayBuffer(1 << 20)), v = cpu.view.bind(cpu); cpu.view = (a, s, w) => (a >>> 20 === 0x400 ? [io, a & 0xfffff] : v(a, s, w));
  cpu.call("T_Load", fn, fkey);
  return { cpu, main(name) { cpu.call("T_Main"); this.save(name); }, menu(name, i, inside = 0) { cpu.call("T_Menu", cpu.call("T_MenuId", i), inside); this.save(name); }, fm(name) { cpu.call("T_Fm"); this.save(name); },
    save(name) { save(name, buffer(cpu, "gStatusLine", 128), buffer(cpu, "gFrameBuffer", 896)); } };
}
const rec = (x) => ({ ...W.blankRecord(), sl1: false, sl2: false, name: "", ...x });
const base = (ham) => (e) => {
  W.putChannel(e, 0, rec({ rx: 44600625, name: "PMR 1", step: 2, bw: 1, pow: 2, ttx: "C5", trx: "C5" })); W.putChannel(e, 11, rec({ rx: 14560000, name: T.rpt, dir: 2, off: 60000, pow: 5, ttx: "C8", bw: 0 }));
  W.putVfo(e, 0, { ...W.blankRecord(), rx: 43350000, bw: 0, pow: 4, memory: false, channel: 0 }); W.putVfo(e, 1, { ...W.blankRecord(), rx: 14550000, memory: true, channel: 11 });
  W.putSettings(e, { ...W.getSettings(e, ham), disp: 3 }, ham);
};
radio(false, base(false)).main("principal"); radio(false, base(false), { fn: TRANSMIT }).main("principal-tx"); radio(false, base(false), { fkey: 1 }).main("principal-f");
radio(false, (e) => { base(false)(e); W.putSettings(e, { ...W.getSettings(e, false), fm: 98.4 }, false); }).fm("fm");
radio(false, base(false)).menu("menu", 0); radio(false, base(false)).menu("menu-dentro", 0, 1);
const status = (() => { const r = radio(false, base(false)); return buffer(r.cpu, "gStatusLine", 128); })();
const cw = (mod, mode = 2) => (e) => { base(true)(e); W.putVfo(e, 0, { ...W.blankRecord(), rx: mod ? 14405000 : 14550000, mod, bw: mod ? 1 : 0, pow: 4, memory: false, channel: 0 }); W.putSettings(e, { ...W.getSettings(e, true), cw: mode, wpm: 18 }, true); };
radio(true, cw(0)).main("ham-mcw"); radio(true, cw(2)).main("ham-cw"); radio(true, cw(0)).menu("ham-menu-cw", 3, 1); radio(true, cw(0)).menu("ham-menu-wpm", 4, 1);

// ---------------------------------------------------------------- mensajeria
class Ham extends Radio {
  static elf = loadElf(fs.readFileSync(process.env.APP_HAM_ELF));
  keysDown = [];
  svc(n, c) { if (n === 14) return; if (n === 16) c.r[0] = this.keysDown.length ? this.keysDown.shift() : 19; else if (n === 17) this.onFrame?.(); else super.svc(n, c); }
  read(r) { if (r === 0x66) return this.scope ? this.level(this.reg[0x38] + this.reg[0x39] * 65536) : 160; if (r === 0x63) return 0; return super.read(r); }
}
const KEYED = Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255);
function node(name, seed, { cls = Radio, ham = false, monte = !ham, role = 0 } = {}) {
  const e = new Uint8Array(8192).fill(0xff); let s = seed * 7919; W.initMesh(e, (n) => new Uint32Array(n).map(() => (s = Math.imul(s, 1103515245) + 12345) >>> 0));
  const m = W.getMesh(e, ham); m.name = name; m.role = role;
  W.putMesh(e, m, ham); const r = new cls(Buffer.from(e), seed); if (monte) r.eeprom[0x1c5c] = 3, r.eeprom[0x1c5d] = 1, r.eeprom.set(Buffer.from(T.canal.padEnd(12, "\0")), 0x1c50), r.eeprom.set(KEYED, 0x1c60);
  r.cpu.limit = 5e8; r.cpu.call("T_Enter"); r.snap = (n) => save(n, status, r.draw()); return r;
}
const go = (r, n) => { for (let i = 0; i < Math.abs(n); i++) r.key(n > 0 ? K.DOWN : K.UP); };
const send = (r, s) => { r.key(K.MENU); r.type(s); r.pause(); r.key(K.MENU); };
{
  const ana = node(T.ana, 3), luis = node(T.luis, 8), eva = node(T.eva, 21, { role: 2 }), all = [luis, eva];
  ana.run(40, all); ana.snap("chat-vacio"); for (const r of [ana, luis, eva]) r.key(K.UP);
  send(ana, T.m1); ana.run(15, all); send(luis, T.m2); luis.run(15, [ana, eva]); send(eva, T.m3); eva.run(15, [ana, luis]);
  // Eva deja de oir para que se vea un envio en marcha
  send(ana, T.m4); ana.snap("chat"); ana.run(15, all);
  ana.key(K.STAR); ana.snap("nodos"); const names = []; for (let i = 0; i < 2; i++) { const id = ana.cpu.sym.gMeshNodes + i * 28; names.push(ana.str(id + 8, 11)); }
  go(ana, names.indexOf(T.luis) + 1); ana.key(K.MENU); ana.type(T.priv); ana.pause(); ana.snap("privado-escribir"); ana.key(K.MENU); ana.run(15, all); send(luis, T.gracias); luis.run(15, [ana, eva]); ana.snap("privado"); luis.snap("privado-otro");
}
{
  const r = node(T.ana, 4); r.key(K.MENU); r.type(T.editor); r.snap("editor"); r.pause(); r.key(K.STAR, true); r.snap("letras"); r.key(K.EXIT); r.key(K.F, true); r.type("ma\xf1ana a las 10, \xf1"); r.snap("enye"); r.key(K.F, true); r.key(K.EXIT);
  r.key(K.F); r.snap("ajustes"); go(r, 9); r.snap("ajustes-2"); go(r, -7); r.key(K.MENU); r.snap("potencia"); r.key(K.EXIT); go(r, 1); r.key(K.MENU); r.snap("modem"); r.key(K.EXIT); go(r, 3); r.key(K.MENU); r.snap("rol"); r.key(K.EXIT);
  go(r, -5); r.key(K.MENU); r.type("446"); r.key(K.STAR); r.type("00625"); r.snap("frecuencia"); r.key(K.EXIT); go(r, -1); r.key(K.MENU); go(r, 1); r.snap("canales"); r.key(K.MENU); go(r, 2); r.snap("canal"); r.key(K.MENU); r.type(T.frase); r.pause(); r.snap("frase");
}
{
  const o = { cls: Ham, ham: true }, a = node("EA1ABC-7", 5, o), b = node("EA2XYZ-15", 9, o); a.run(40, [b]); a.key(K.MENU); a.key(K.STAR); a.type("cq cq"); a.pause(); a.key(K.MENU); a.run(15, [b]);
  send(b, T.cq); b.run(15, [a]); a.snap("ham-chat"); a.key(K.F); a.snap("ham-ajustes"); go(a, 5); a.key(K.MENU); a.snap("ham-indicativo"); a.key(K.EXIT); a.key(K.EXIT); a.key(K.STAR); a.snap("ham-nodos");
}
{
  const r = node("EA1ABC-7", 5, { cls: Ham, ham: true }), hill = (f, c, w, h) => Math.max(0, h * (1 - Math.abs(f - c) / w)); let n = 9;
  r.scope = true; r.level = (f) => 100 + ((n = (n * 73 + 41) % 251) % 7) + Math.round(hill(f, 43357500, 3200, 58) + hill(f, 43332500, 2500, 34) + hill(f, 43377500, 1800, 20));
  r.keysDown = [5, 5, 5, ...Array(30).fill(19), K.EXIT]; let k = 0; r.onFrame = () => { if (++k === 1) save("ham-analizador", status, buffer(r.cpu, "gFrameBuffer", 896)); }; r.cpu.call("T_Scope");
}
for (const [name, r] of [["arranque", node(T.ana, 3)], ["ham-arranque", node("EA1ABC-7", 5, { cls: Ham, ham: true })]]) { r.cpu.call("T_Welcome"); save(name, Buffer.alloc(128), buffer(r.cpu, "gFrameBuffer", 896)); }
fs.writeFileSync(process.argv[2], JSON.stringify(out)); console.log(Object.keys(out).length, "pantallas");
