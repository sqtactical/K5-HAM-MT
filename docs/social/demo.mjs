// SPDX-License-Identifier: AGPL-3.0-only
// Graba la animacion del README: tres radios con el firmware real en el emulador. La primera y la ultima no se
// oyen, y la de en medio repite sus mensajes. La lanza generar.py, que dibuja lo que sale de aqui.
import assert from "node:assert/strict";
import fs from "node:fs";
import { K, Radio } from "../../tests/radio.mjs";

const T = process.env.IDIOMA === "en"
  ? { names: ["Ann", "Eve", "Luke"], ch: "hills", say: "going up", reply: "great" }
  : { names: ["Ana", "Eva", "Luis"], ch: "monte", say: "subo ya", reply: "vale" };
const W = new Function(/<script id="core">([\s\S]*?)<\/script>/.exec(fs.readFileSync(new URL("../../web/programador.html", import.meta.url), "utf8"))[1] + "; return UVK5;")();
const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255);

const radios = T.names.map((name, i) => {
  const e = new Uint8Array(8192).fill(0xff); let s = (i + 3) * 7919;
  W.initMesh(e, (n) => new Uint32Array(n).map(() => (s = Math.imul(s, 1103515245) + 12345) >>> 0));
  const m = W.getMesh(e); m.name = name; m.role = i === 1 ? 2 : 0; Object.assign(m.channels[1], { name: T.ch, on: true, enc: true, phrase: true, key }); W.putMesh(e, m);
  const r = new Radio(Buffer.from(e), i + 3); r.cpu.limit = 5e8; r.cpu.call("T_Enter"); r.key(K.UP); return r;
});
const [a, , c] = radios, frames = [];
let rec = false;
function shot(ms, air = "") {
  if (!rec) return;
  const f = { a: a.draw().toString("base64"), c: c.draw().toString("base64"), air, ms }, last = frames.at(-1);
  if (last && last.a === f.a && last.c === f.c && last.air === air) last.ms += ms; else frames.push(f);
}
// cada radio solo oye a sus vecinas
function run(s) {
  for (let i = 0; i < s * 100; i++) {
    radios.forEach((r, n) => {
      r.cpu.call("T_Slice");
      for (const f of r.out.splice(0)) { shot(650, "tx" + n); for (const m of [n - 1, n + 1]) radios[m]?.hear(f); shot(60); }
    });
    if (i % 10 === 9) shot(100);
  }
}
const MAP = [" ", ".,?!-:/@", "abc", "def", "ghi", "jkl", "mno", "pqrs", "tuv", "wxyz"];
function write(r, text) {
  r.key(K.MENU); shot(450);
  for (const ch of text) { const k = MAP.findIndex((m) => m.includes(ch)); for (let i = 0; i <= MAP[k].indexOf(ch); i++) { r.key(k); shot(i === MAP[k].indexOf(ch) ? 230 : 120); } }
  run(1.2); r.key(K.MENU); shot(80);
}
run(90); rec = true; shot(1000);
write(a, T.say); run(5);
write(c, T.reply); run(5);
frames.at(-1).ms = 2800;
assert.deepEqual(a.messages.map((m) => m.text), [T.say, T.reply]); assert.deepEqual(c.messages.map((m) => m.text), [T.say, T.reply]);
fs.writeFileSync(process.argv[2], JSON.stringify({ names: T.names, frames }));
console.log(frames.length, "imagenes,", frames.reduce((s, f) => s + f.ms, 0) / 1000, "s");
