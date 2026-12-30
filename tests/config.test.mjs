// Licensed under the Apache License, Version 2.0
// El configurador web frente al codigo que carga y guarda los ajustes en la radio, en las dos versiones.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Cpu, loadElf } from "./thumb.mjs";

const W = new Function(/<script id="core">([\s\S]*?)<\/script>/.exec(fs.readFileSync(new URL("../web/programador.html", import.meta.url), "utf8"))[1] + "; return UVK5;")();
const elf = { false: loadElf(fs.readFileSync(process.env.SETTINGS_ELF)), true: loadElf(fs.readFileSync(process.env.SETTINGS_HAM_ELF)) };
const ORDER = ["sql", "main", "rxmode", "agc", "rxoff", "vfoopen", "call", "fm", "tot", "mic", "roger", "sqtone", "resume", "slist", "pri1", "pri1a", "pri1b", "pri2", "pri2a", "pri2b", "bltime", "blmax", "blmin", "bltrx", "disp", "battxt", "ponmsg", "beep",
  "f1s", "f1l", "f2s", "f2l", "mlong", "autolock", "lock", "save", "battype", "side", "live", "dpre", "dfirst", "dhash", "dper", "dint", "flock", "tx200", "tx350", "tx500", "en350"];
let seed = 7; const rand = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const blank = () => { const e = new Uint8Array(8192).fill(0xff); for (let i = 0x1e00; i < 0x2000; i++) e[i] = i & 255; return e; };
const rnd = (n) => new Uint32Array(n).fill(12345);

function radio(e, ham) {
  const cpu = new Cpu(elf[ham], (n, c) => { const a = c.r[0] & 0xffff; if (n === 10) c.bytes(c.r[1], c.r[2] & 255).set(e.subarray(a, a + (c.r[2] & 255))); else if (n === 11) { assert.ok(a < 0x1e00); e.set(c.bytes(c.r[1], 8), a); } });
  cpu.flash.set([0x70, 0x47], 0); const io = new DataView(new ArrayBuffer(1 << 20)), v = cpu.view.bind(cpu); cpu.view = (a, s, w) => (a >>> 20 === 0x400 ? [io, a & 0xfffff] : v(a, s, w));
  const order = [...ORDER, ...(ham ? ["cw", "wpm"] : ["scren"])]; assert.deepEqual([...order, "upcode", "downcode"].sort(), W.settingsFor(ham).map((s) => s.id).sort(), "se prueban todos los ajustes");
  return { cpu, load() { cpu.call("T_Load"); return this; }, get settings() {
    const o = Object.fromEntries(order.map((id, i) => [id, cpu.call("T_Get", i) >>> 0])); o.fm /= 10; for (const k of ["pri1a", "pri1b", "pri2a", "pri2b"]) if (o[k] > 199) o[k] = 255;
    ["upcode", "downcode"].forEach((k, i) => (o[k] = Buffer.from(cpu.bytes(cpu.call("T_Code", i), 16)).toString("latin1").split("\0")[0])); return o; } };
}
const sorted = (o) => Object.fromEntries(Object.entries(o).sort());
// una memoria al azar, con valores buenos y malos en cada ajuste
function noise(e) { for (let a = 0xe70; a < 0xf50; a++) { if (a >= 0xf30 && a < 0xf40) continue; const k = rand(4); e[a] = k === 0 ? 0xff : k === 1 ? rand(256) : rand(12); } if (rand(2)) for (const a of [0xef8, 0xf08]) { const n = 1 + rand(16); for (let i = 0; i < 16; i++) e[a + i] = i < n ? "0123456789ABCD*#".charCodeAt(rand(16)) : 0; } return e; }
function randomSettings(ham) {
  const v = {}; for (const s of W.settingsFor(ham)) v[s.id] = s.kind === "on" ? rand(2) : s.kind === "chan" ? (s.always || rand(2) ? rand(200) : 255) : s.kind === "num" ? Math.round((s.min + rand(Math.round((s.max - s.min) / (s.step ?? 1)) + 1) * (s.step ?? 1)) * 10) / 10 : s.kind === "mhz" ? rand(s.max + 1) : s.kind === "dtmf" ? Array.from({ length: 1 + rand(16) }, () => "0123456789ABCD*#"[rand(16)]).join("") : W.optionsOf(s, ham)[rand(W.optionsOf(s, ham).length)][0];
  if (v.blmin >= v.blmax) v.blmin = v.blmax - 1; return v;
}

for (const ham of [false, true]) {
  const name = ham ? "HAM" : "normal";
  test(`${name}: la web lee cada ajuste igual que la radio, tambien con basura en la memoria`, () => {
    for (let i = 0; i < 150; i++) { const e = i ? noise(blank()) : blank(); assert.deepEqual(sorted(W.getSettings(e, ham)), sorted(radio(e, ham).load().settings), "memoria " + i); }
  });
  test(`${name}: la radio entiende cada ajuste que escribe la web, y al guardarlos no cambian`, () => {
    for (let i = 0; i < 150; i++) {
      const e = noise(blank()), v = randomSettings(ham), before = e.slice(); assert.equal(W.checkSettings(v, ham), null); W.putSettings(e, v, ham); assert.deepEqual(W.getSettings(e, ham), v);
      for (let a = 0; a < 8192; a++) if (e[a] !== before[a]) assert.ok(a >= 0xe70 && a < 0xf50 && !(a >= 0xf30 && a < 0xf40), "fuera de los ajustes: " + a.toString(16));
      const r = radio(e, ham).load(); assert.deepEqual(sorted(r.settings), sorted(v)); r.cpu.call("T_Save"); assert.deepEqual(W.getSettings(e, ham), v, "tras guardar en la radio");
    }
  });
  test(`${name}: canales y frecuencias A y B, con todos sus campos`, () => {
    const starts = [1800000, 10800000, 13700000, 17400000, 35000000, 40000000, 47000000];
    const any = (bandNo = rand(7)) => {
      const step = rand(21), s = W.STEPS[step], tone = () => ["", "C" + rand(55), "N" + rand(104), "I" + rand(104)][rand(4)]; let rx = starts[bandNo] + rand(2000000); rx = s === 833 ? Math.ceil(rx / 2500) * 2500 : Math.ceil(rx / s) * s; assert.ok(W.fitsStep(rx, step));
      return { rx, off: s === 833 ? 0 : s * rand(10), dir: rand(3), mod: 0, trx: tone(), ttx: tone(), bw: rand(5), pow: rand(6), step, rev: !!rand(2), bcl: !!rand(2), ptt: rand(5), comp: rand(4), scr: rand(11) };
    };
    const seen = (r, v) => { const f = Array.from({ length: 16 }, (_, i) => r.cpu.call("T_VfoGet", v, i)), t = (k, c) => ["", "C" + c, "N" + c, "I" + c][k]; return { rx: f[0], off: f[1], dir: f[2], mod: f[3], trx: t(f[4], f[5]), ttx: t(f[6], f[7]), bw: f[8], pow: f[9], step: f[10], rev: !!f[11], bcl: !!f[12], ptt: f[13], comp: f[14], scr: f[15] }; };
    for (let i = 0; i < 80; i++) {
      const e = blank(), a = any(), b = any(i % 7), ch = { ...any(), sl1: !!rand(2), sl2: !!rand(2), name: "Canal " + i }, k = rand(200); a.comp = b.comp;   // el compresor es comun a A y B en la misma banda
      W.putVfo(e, 0, { ...a, memory: false, channel: 0 }); W.putVfo(e, 1, { ...b, memory: false, channel: 9 }); const r = radio(e, ham).load();
      for (const [v, c] of [[0, a], [1, b]]) { r.cpu.call("T_Vfo", v); { const got = seen(r, v); for (const k in c) assert.equal(got[k], c[k], `VFO ${v}: ${k} ${got[k]} ${JSON.stringify(c)}`); } assert.deepEqual(W.getVfo(e, v), { ...c, memory: false, channel: v ? 9 : 0 }); }
      r.cpu.call("T_VfoSave", 0); assert.deepEqual(W.getVfo(e, 0), { ...a, memory: false, channel: 0 }, "tras guardarlo la radio");
      W.putChannel(e, k, ch); W.putVfo(e, 1, { ...b, memory: true, channel: k }); r.load(); r.cpu.call("T_Vfo", 1); const { sl1, sl2, name: nm, ...plain } = ch; assert.deepEqual(seen(r, 1), plain, "canal"); assert.equal(r.cpu.call("T_VfoGet", 1, 16), k); assert.deepEqual(W.getChannel(e, k), ch);
    }
  });
}

test("el aviso del paso coincide con el redondeo de la radio", () => {
  for (let step = 0; step < 21; step++) for (let i = 0; i < 12; i++) { const e = blank(), f = 43300000 + rand(20000) * (i % 2 ? 1 : 125); W.putVfo(e, 0, { ...W.blankRecord(), rx: f, step, memory: false, channel: 0 }); const r = radio(e, false).load(); r.cpu.call("T_Vfo", 0); assert.equal(r.cpu.call("T_VfoGet", 0, 0) === f, W.fitsStep(f, step), `${f} paso ${W.STEPS[step]}`); }
});

test("los datos malos se avisan y no se escriben", () => {
  const base = W.getSettings(blank(), true); for (const [id, v] of [["sql", 10], ["sql", NaN], ["sql", 1.5], ["fm", 87.45], ["fm", 120], ["wpm", 4], ["dpre", 305], ["rxoff", NaN], ["rxoff", 15000001], ["upcode", ""], ["upcode", "12E"], ["downcode", "1".repeat(17)], ["blmin", 10], ["blmax", 0]]) assert.ok(W.checkSettings({ ...base, [id]: v }, true), `${id} ${v}`);
  assert.equal(W.checkSettings(base, true), null); const e = blank(), c = e.slice(); W.putSettings(e, base, true); assert.deepEqual(e, c, "sin cambios no toca ni un byte");
});

test("el resumen dice lo que cambia, y nada si no cambia nada", () => {
  const a = blank(); W.initMesh(a, rnd); const b = a.slice(); assert.deepEqual(W.describe(a, b, false), []);
  W.putSettings(b, { ...W.getSettings(b, false), sql: 3, f1s: 7 }, false); W.putChannel(b, 4, { ...W.blankRecord(), rx: 14550000, sl1: false, sl2: false, name: "Repe" }); W.putVfo(b, 0, { ...W.getVfo(b, 0), rx: 14550000 });
  const d = W.describe(a, b, false); assert.equal(d.length, 4); assert.ok(d[0].includes("Silenciador: de «1» a «3»") && d[1].includes("Radio FM") && d[2].includes("145.50000") && d[3] === "Canal 5 Repe: nuevo.", d.join("|"));
  assert.deepEqual(W.describe(b, a, false, false), ["Canal 5 Repe: se borra."]);
});

test("CSV de CHIRP: ida y vuelta, y uno con lo que escribe CHIRP", () => {
  const list = Array.from({ length: 60 }, (_, i) => { const c = (k) => ["", "C" + ((i * k) % 50), "N" + ((i * k) % 104), "I" + ((i * k) % 104)][(i * k) % 4]; return [i * 3, { ...W.blankRecord(), rx: 14400000 + i * 1250, off: i * 1000, dir: i % 3, mod: i % 3, bw: i % 3 ? 0 : i % 2, trx: c(3), ttx: c(5), pow: i % 6, step: i % 21, sl1: false, sl2: false, name: i % 7 ? "C " + i : 'a,"b"' }]; });
  const back = W.fromCsv(W.toCsv(list)); assert.deepEqual(back.warnings, []); assert.deepEqual(back.channels, list);
  const text = "\ufeffLocation,Name,Frequency,Duplex,Offset,Tone,rToneFreq,cToneFreq,DtcsCode,DtcsPolarity,RxDtcsCode,CrossMode,Mode,TStep,Skip,Power,Comment\n1,REPE UHF,438.725000,-,7.600000,TSQL,88.5,123.0,023,NN,023,Tone->Tone,NFM,12.50,,High,x\n2,SPLIT,145.000000,split,145.600000,Tone,67.0,88.5,023,NN,023,Tone->Tone,FM,5.00,,1.0W,\n3,DCS,446.006250,,0.000000,DTCS,88.5,88.5,047,NR,047,Tone->Tone,NFM,6.25,S,0.5W,\n4,RX,118.100000,off,0.000000,,88.5,88.5,023,NN,023,Tone->Tone,AM,8.33,,,\n300,X,145.0,,0,,88.5,88.5,023,NN,023,Tone->Tone,FM,5,,,\n5,Raro,70.2,,0,Cross,88.5,33.3,023,NN,023,Tone->Tone,DV,5,,,\n6,Lejos,700.0,,0,,,,,,,,FM,5,,,\n";
  const { channels, warnings } = W.fromCsv(text), c = Object.fromEntries(channels); assert.deepEqual(Object.keys(c), ["0", "1", "2", "3", "4"]); assert.equal(warnings.length, 5, warnings.join("|"));
  assert.deepEqual([c[0].rx, c[0].off, c[0].dir, c[0].bw, c[0].ttx, c[0].trx], [43872500, 760000, 2, 1, "C18", "C18"]); assert.deepEqual([c[1].off, c[1].dir, c[1].ttx, c[1].trx, c[1].pow], [60000, 1, "C0", "", 3]); assert.deepEqual([c[2].ttx[0], c[2].trx[0], c[2].ttx.slice(1) === c[2].trx.slice(1)], ["N", "I", true]); assert.equal(c[3].mod, 1);
  assert.throws(() => W.fromCsv("hola,que\n1,2\n"), /CHIRP/); assert.throws(() => W.fromCsv(""), /CHIRP/);
});

test("una configuracion guardada se aplica a otra radio sin cambiarle nombre, identidad ni calibracion", () => {
  const src = blank(); W.initMesh(src, rnd); const m = W.getMesh(src); m.name = "Origen"; m.modem = 5; W.putMesh(src, m); W.putSettings(src, { ...W.getSettings(src, false), sql: 5 }, false);
  const { e: cfg, ham } = W.fromConfig(W.toConfig(src, false)); assert.equal(ham, false); assert.deepEqual(cfg.subarray(0, 0x1e00), src.subarray(0, 0x1e00)); assert.ok(cfg.subarray(0x1e00).every((x) => x === 0xff), "no lleva calibracion");
  const dst = blank(); W.initMesh(dst, (n) => new Uint32Array(n).fill(99999)); dst[0x1e33] = 77; const d = W.getMesh(dst); d.name = "Destino"; W.putMesh(dst, d); const out = W.applyConfig(dst, cfg, rnd), o = W.getMesh(out);
  assert.equal(o.name, "Destino"); assert.equal(o.id, d.id); assert.equal(o.modem, 5); assert.equal(W.getSettings(out, false).sql, 5); assert.deepEqual(out.subarray(0x1e00), dst.subarray(0x1e00));
  // HAM: el indicativo de la configuracion solo se usa si la radio aun no tiene uno
  const h = src.slice(), hm = W.getMesh(h, true); hm.name = "EA1ABC-7"; W.putMesh(h, hm, true); assert.equal(W.getMesh(W.applyConfig(dst, h, rnd, true), true).name, "EA1ABC-7"); const own = dst.slice(); W.putMesh(own, { ...hm, name: "EA2XYZ-3" }, true); assert.equal(W.getMesh(W.applyConfig(own, h, rnd, true), true).name, "EA2XYZ-3");
  for (const bad of ["{}", "x", '{"tipo":"uvk5-config","version":1,"datos":"AAAA"}']) assert.throws(() => W.fromConfig(bad));
});
