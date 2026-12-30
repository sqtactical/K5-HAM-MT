// Licensed under the Apache License, Version 2.0
// Que no quede ningun texto de la web sin traducir. No necesita compilar nada: node --test tests/i18n.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../web/programador.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const script = (re) => re.exec(html)[1];
const core = script(/<script id="core">([\s\S]*?)<\/script>/), i18n = script(/<script id="i18n">([\s\S]*?)<\/script>/), ui = script(/<script>\n([\s\S]*?)<\/script>/);
const W = new Function(core + "; return UVK5;")(), I = new Function(i18n + "; return I18N;")();
I.use("en");
// palabras y signos que solo salen en espanol
const SPANISH = /[áéíóúñ¿¡«»]|(?<![\w-])(de|del|la|el|los|las|que|se|un|una|con|sin|canal|canales|radio leída|frecuencia|tono|clave|nombre|nada|siempre|segundos|y)(?![\w-])/i;
const left = (list) => [...new Set(list)].filter((s) => !s.startsWith("EL · ") && /[a-z]{2}/i.test(s) && SPANISH.test(I.tr(s)));

test("los textos fijos de la pagina", () => {
  const body = html.slice(html.indexOf("<main>"), html.indexOf("</main>")).replace(/<style[\s\S]*?<\/style>/g, "");
  const texts = [...body.matchAll(/>([^<]+)</g)].map((m) => m[1].trim()), attrs = [...body.matchAll(/(?:placeholder|aria-label)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(texts.filter(Boolean).length > 60); assert.deepEqual(left([...texts, ...attrs]), []);
});

test("los textos del programa", () => {
  const code = (core + ui).split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n"), found = [];
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) found.push(m[1]);
  for (const m of code.matchAll(/`((?:[^`\\$]|\\.|\$\{[^{}`]*\})*)`/g)) found.push(m[1].replace(/\$\{[^{}]*\}/g, "7"));
  const parts = ["tipo", "Desplazamiento", " de ", " del canal ", "Duplicar el canal ", "Quitar el canal "];
  const bad = left(found.filter((s) => !parts.includes(s) && !/^( de |, con | del )/.test(s) && !/=>|\(\)|;$|^[)\],]/.test(s)));
  // trozos de frases, que se comprueban ya montadas en las otras pruebas
  const pieces = ["en el canal ", "se borra", "nuevo", "cambia", ", de 10 en 10", " · sin radio", " (era de la otra versión: revísala)", "Frecuencia 7: ahora 7.", "Frecuencia 7: 7"];
  assert.deepEqual(bad.filter((s) => !pieces.includes(s) && !/^(Configuración abierta7|la radio no llega|el número no está|la frecuencia de transmisión no vale|era solo|no se entiende|el tono 7|el código DCS 7|el tipo de tono 7|el modo 7)/.test(s)), []);
});

test("todos los ajustes, sus opciones y sus errores", () => {
  for (const ham of [false, true]) {
    const e = new Uint8Array(8192).fill(0xff), v = W.getSettings(e, ham), out = Object.values(W.GROUPS);
    for (const s of W.settingsFor(ham)) {
      out.push(s.label, s.unit ? `${s.label}, ${s.unit}` : "", s.help ?? "", ...(["sel", "action"].includes(s.kind) ? W.optionsOf(s, ham).map((o) => o[1]) : []), W.showSetting(s, v[s.id], ham));
      for (const x of [NaN, -1, 1e12, "?"]) { const r = W.checkSettings({ ...v, [s.id]: x }, ham); if (r) out.push(r.text); }
    }
    out.push(W.checkSettings({ ...v, blmin: 9, blmax: 1 }, ham).text);
    assert.deepEqual(left(out), []);
  }
});

test("el resumen de cambios y los avisos del CSV", () => {
  const a = new Uint8Array(8192).fill(0xff); W.initMesh(a, () => [12345]);
  const rec = (x) => ({ ...W.blankRecord(), rx: 14550000, sl1: false, sl2: false, name: "", ...x });
  W.putChannel(a, 0, rec({ name: "Uno" })); W.putChannel(a, 1, rec({}));
  const b = a.slice(), m = W.getMesh(b); m.name = "Eva"; W.putMesh(b, m); W.putChannel(b, 0, null); W.putChannel(b, 1, rec({ rx: 14560000 })); W.putChannel(b, 2, rec({ name: "Tres" }));
  W.putSettings(b, { ...W.getSettings(b, false), sql: 4, f1s: 7, disp: 2, call: 3, bltime: 1 }, false);
  W.putVfo(b, 0, { ...W.getVfo(b, 0), rx: 43350000, memory: false }); W.putVfo(b, 1, { ...W.getVfo(b, 1), memory: true, channel: 2 });
  const d = W.describe(a, b, false);
  assert.ok(d.length >= 10); assert.deepEqual(left(d), []);
  assert.ok(d.map(I.tr).includes("Upper side key, short: from “Monitor (open squelch)” to “FM radio”."), d.map(I.tr).join("\n"));
  assert.ok(d.map(I.tr).includes("Channel 3 Tres: new.") && d.map(I.tr).includes("Channel 1 Uno: deleted.") && d.map(I.tr).includes("Channel 2: changed."));
  const head = "Location,Name,Frequency,Duplex,Offset,Tone,rToneFreq,cToneFreq,DtcsCode,DtcsPolarity,Mode\n";
  const w = W.fromCsv(head + ["300,a,145.5", "1,a,700", "2,a,145.5,split,700", "3,a,145.5,off", "4,a,145.5,?", "5,a,145.5,,,Tone,12.3", "6,a,145.5,,,DTCS,,,999", "7,a,145.5,,,Raro", "8,a,145.5,,,,,,,,DMR"].map((l) => l + ",".repeat(10 - l.split(",").length + 1)).join("\n")).warnings;
  assert.ok(w.length >= 9, w.join("\n")); assert.deepEqual(left(w), []);
});

test("cada traduccion conserva sus huecos y sigue haciendo falta", () => {
  const source = (html.replace(i18n, "")), built = /^(Frecuencia [AB]: |M · 2,5|otro firmware|normal$|normal ·|HAM ·|1 minuto|Configuración abierta|\+?\d)/;
  for (const [es, en] of Object.entries(I.EN)) {
    assert.equal(es.split("{}").length, en.split("{}").length, es);
    if (!es.includes("{}") && !built.test(es)) assert.ok(source.includes(es), "no se usa: " + es);
  }
});

test("los mensajes que se montan por partes", () => {
  const tail = " La radio conserva su nombre, su identidad y su calibración. Pulsa «Escribir en la radio» para aplicarla.";
  assert.deepEqual(left(["normal · sin radio", "HAM · sin radio", "Configuración abierta." + tail, "Configuración abierta (era de la otra versión: revísala)." + tail, "Frecuencia A: ese canal está vacío.", "Frecuencia B: ahora en el canal 3.", "3 canales importados, con 2 avisos: están debajo de la tabla.", "3 canales importados.", "5 de 200 canales"]), []);
});

test("los nombres del usuario y el espanol no se tocan", () => {
  assert.equal(I.tr("  Escribir \n"), "  Write \n"); assert.equal(I.tr("+15,5 dB"), "+15.5 dB"); assert.equal(I.tr("7 · Casa"), "7 · Casa");
  I.use("es"); assert.equal(I.tr("Escribir"), "Escribir"); I.use("en");
});
