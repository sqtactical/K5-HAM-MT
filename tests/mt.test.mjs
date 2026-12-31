// SPDX-License-Identifier: AGPL-3.0-only
// Version con el protocolo de Meshtastic. Aqui se escriben y leen los paquetes con un codificador aparte,
// hecho a partir de los .proto oficiales: hace de nodo Meshtastic en modo radioaficionado.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ALL, CLIENT, FAIL, MUTE, Net, OK, ROUTER } from "./net.mjs";
import { K, Radio, savePng } from "./radio.mjs";
import { loadElf } from "./thumb.mjs";

// numero de campo y tipo, como en mesh.proto y telemetry.proto
const SCHEMA = {
  Data: { portnum: [1, "v"], payload: [2, "b"], want_response: [3, "v"], dest: [4, "f"], source: [5, "f"], request_id: [6, "f"], reply_id: [7, "f"], emoji: [8, "f"], bitfield: [9, "v"], xeddsa_signature: [10, "b"] },
  User: { id: [1, "b"], long_name: [2, "b"], short_name: [3, "b"], macaddr: [4, "b"], hw_model: [5, "v"], is_licensed: [6, "v"], role: [7, "v"], public_key: [8, "b"], is_unmessagable: [9, "v"] },
  Routing: { route_request: [1, "b"], route_reply: [2, "b"], error_reason: [3, "v"], ack_proof: [4, "b"] },
  RouteDiscovery: { route: [1, "F"], snr_towards: [2, "V"], route_back: [3, "F"], snr_back: [4, "V"] },
  Position: { latitude_i: [1, "f"], longitude_i: [2, "f"], altitude: [3, "v"], time: [4, "f"], location_source: [5, "v"], precision_bits: [23, "v"] },
  Telemetry: { time: [1, "f"], device_metrics: [2, "b"], environment_metrics: [3, "b"] },
  DeviceMetrics: { battery_level: [1, "v"], voltage: [2, "f"], channel_utilization: [3, "f"], air_util_tx: [4, "f"], uptime_seconds: [5, "v"] },
};
const vint = (n) => { let v = BigInt.asUintN(64, BigInt(n)); const o = []; do { o.push(Number(v & 127n) | (v > 127n ? 128 : 0)); v >>= 7n; } while (v); return Buffer.from(o); };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
function enc(type, o) {
  return Buffer.concat(Object.entries(o).map(([k, x]) => {
    const [n, t] = SCHEMA[type][k], tag = (w) => vint((n << 3) | w), blob = (b) => Buffer.concat([tag(2), vint(b.length), b]);
    return t === "v" ? Buffer.concat([tag(0), vint(x)]) : t === "f" ? Buffer.concat([tag(5), u32(x)]) : blob(t === "F" ? Buffer.concat(x.map(u32)) : t === "V" ? Buffer.concat(x.map(vint)) : Buffer.from(x));
  }));
}
function dec(type, b) {
  const o = {}; let p = 0; const v = () => { let r = 0n, s = 0n, c; do { assert.ok(p < b.length, "varint cortado"); c = b[p++]; r |= BigInt(c & 127) << s; s += 7n; } while (c & 128); return r; };
  while (p < b.length) {
    const tag = Number(v()), e = Object.entries(SCHEMA[type]).find(([, x]) => x[0] === tag >> 3); assert.ok(e, `${type}: campo ${tag >> 3}`);
    const [k, [, t]] = e, wire = tag & 7; assert.equal(wire, t === "v" ? 0 : t === "f" ? 5 : 2, `${type}.${k}`);
    if (wire === 0) o[k] = Number(v()); else if (wire === 5) { o[k] = b.readUInt32LE(p); p += 4; } else {
      const n = Number(v()); assert.ok(p + n <= b.length); const x = b.subarray(p, p + n), end = p + n;
      if (t === "V") { o[k] = []; while (p < end) o[k].push(Number(BigInt.asIntN(32, v()))); } else { o[k] = t === "F" ? Array.from({ length: n / 4 }, (_, i) => x.readUInt32LE(i * 4)) : x; p = end; }
    }
  }
  return o;
}
// CRC del SX126x como lo configura RadioLib: desde 0x1D0F e invertido
const crc = (b) => { let c = 0x1d0f; for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : c << 1; } return c ^ 0xffff; };
const hash = (name) => [...Buffer.from(name)].reduce((a, c) => a ^ c, 0);
const pad = (b) => Buffer.concat([b, Buffer.alloc(-b.length & 7, 0x5a)]);
let serial = 0x5000;
function frame({ to = ALL, from = 0x900, id = ++serial, hop = 3, start = 3, ack = 0, mqtt = 0, ch = "Test", next = 0, relay = from & 255, data, raw }) {
  const body = raw ?? enc("Data", data), L = 16 + body.length, b = Buffer.alloc(1 + L + 2); b[0] = L; b.writeUInt32LE(to >>> 0, 1); b.writeUInt32LE(from >>> 0, 5); b.writeUInt32LE(id >>> 0, 9);
  b[13] = hop | (ack << 3) | (mqtt << 4) | (start << 5); b[14] = hash(ch); b[15] = next; b[16] = relay; body.copy(b, 17); b.writeUInt16BE(crc(b.subarray(0, 1 + L)), 1 + L); return pad(b);
}
function parse(b) {
  const L = b[0]; assert.equal(b.length, (L + 10) & ~7, "relleno justo"); assert.equal(b.readUInt16BE(1 + L), crc(b.subarray(0, 1 + L)), "CRC");
  const d = dec("Data", b.subarray(17, 1 + L));
  return { to: b.readUInt32LE(1), from: b.readUInt32LE(5), id: b.readUInt32LE(9), hop: b[13] & 7, ack: (b[13] >> 3) & 1, mqtt: (b[13] >> 4) & 1, start: b[13] >> 5, hash: b[14], next: b[15], relay: b[16], data: d, L };
}
const text = (s, more = {}) => ({ portnum: 1, payload: Buffer.from(s), ...more });
const core = loadElf(fs.readFileSync(process.env.MESH_MT_ELF));
const CALLS = "ABCDEFGH";
const spec = (i, o = {}) => ({ elf: core, channels: [{ name: "Test" }], call: "EA1AB" + CALLS[i], ssid: 0, ...o });
// en fila: cada radio solo oye a sus vecinas
const line = (n, { opts = {}, each = () => ({}) } = {}) => new Net(n, Array.from({ length: n - 1 }, (_, i) => [i, i + 1]), { bps: 1200, ...opts, nodes: Array.from({ length: n }, (_, i) => spec(i, each(i))) });
const texts = (n) => n.inbox.map((m) => m.text);
const from = (n, since = 0) => n.sent.slice(since).map(parse);
// una sola radio que ya se ha presentado, frente a paquetes escritos aqui
const alone = (o) => { const net = new Net(1, [], { bps: 4800, nodes: [spec(0, o)] }); net.run(20); const n = net.nodes[0]; n.mark = n.sent.length; n.new = () => { const x = from(n, n.mark); n.mark = n.sent.length; return x; }; n.hear = (f, s = 8, rssi) => { n.receive(frame(f), rssi); net.run(s); return n.new(); }; n.net = net; return n; };
const ME = 0x1000;

test("MT: el CRC de estas pruebas es el estandar", () => { assert.equal(crc(Buffer.from("123456789")) ^ 0xffff, 0xe5cc); });

test("MT: los campos coinciden con los .proto oficiales", { skip: !process.env.MT_PROTO && "sin MT_PROTO" }, () => {
  const src = ["mesh.proto", "telemetry.proto"].map((f) => fs.readFileSync(path.join(process.env.MT_PROTO, f), "utf8")).join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*/g, "");
  for (const [m, fields] of Object.entries(SCHEMA)) {
    const at = src.search(new RegExp(`message ${m} \\{`)); let depth = 0, end = at; do { if (src[end] === "{") depth++; if (src[end] === "}") depth--; end++; } while (depth || !src.slice(at, end).includes("{")); const body = src.slice(at, end);
    for (const [k, [n, t]] of Object.entries(fields)) { const f = new RegExp(`(repeated )?([\\w.]+) ${k} = (\\d+)`).exec(body); assert.ok(f, `${m}.${k}`); assert.equal(+f[3], n, `${m}.${k}`); const w = /fixed32|float/.test(f[2]) ? "f" : /string|bytes|RouteDiscovery|Metrics/.test(f[2]) ? "b" : "v"; assert.equal(f[1] ? w.toUpperCase() : w, t, `${m}.${k}`); }
  }
});

test("MT: se presenta con su indicativo, con licencia y sin cifrar", () => {
  const net = line(1, { each: () => ({ ssid: 7, role: ROUTER }) }); net.run(10); const [p] = from(net.nodes[0]); assert.equal(p.data.portnum, 4); assert.equal(p.to, ALL); assert.equal(p.hash, hash("Test")); assert.equal(p.hop, 3); assert.equal(p.start, 3); assert.equal(p.mqtt, 0); assert.equal(p.next, 0); assert.equal(p.relay, 255, "el byte 0 no existe: se usa 255"); assert.equal(p.ack, 0);
  const u = dec("User", p.data.payload); assert.equal(u.id.toString(), "!00001000"); assert.equal(u.long_name.toString(), "EA1ABA-7"); assert.equal(u.short_name.toString(), "1ABA"); assert.equal(u.is_licensed, 1); assert.equal(u.role, 2); assert.equal(u.hw_model, 255); assert.equal(p.data.bitfield, 0, "que no se suba a MQTT");
});

test("MT: se identifica al menos cada 10 minutos, tambien con la cola llena", () => {
  for (const busy of [false, true]) { const net = line(1), n = net.nodes[0]; for (let i = 0; i < 1300; i++) { if (busy) n.send("x".repeat(48), 0x7777); net.run(2); } const t = net.log.filter((x) => parse(x.frame).data.portnum === 4).map((x) => x.t / 100); assert.ok(t.length >= 5); for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] <= 600); assert.ok(2600 - t.at(-1) <= 600); }
});

test("MT: texto a todos: llega una vez, se reenvia y se confirma al oirlo", () => {
  const net = line(3); net.run(30); const n = net.nodes[0], id = n.send("CQ de EA1"); net.run(25); assert.deepEqual(texts(net.nodes[1]), ["CQ de EA1"]); assert.deepEqual(texts(net.nodes[2]), ["CQ de EA1"]); assert.equal(n.status[id], OK);
  const mine = from(n).filter((p) => p.id === id && p.from === n.id); assert.equal(mine.length, 1); assert.equal(mine[0].ack, 1); const r = from(net.nodes[1]).filter((p) => p.id === id); assert.equal(r.length, 1); assert.equal(r[0].hop, 2); assert.equal(r[0].start, 3); assert.equal(r[0].relay, 0x01); assert.equal(net.nodes[2].inbox[0].hops, 1);
});

test("MT: directo con dos saltos: solo lo lee el destinatario, y el ACK vuelve", () => {
  const net = line(4); net.run(40); const id = net.nodes[0].send("hola", ME + 3); net.run(60); assert.deepEqual(texts(net.nodes[3]), ["hola"]); assert.ok(net.nodes[3].inbox[0].direct); for (const i of [1, 2]) assert.deepEqual(texts(net.nodes[i]), []); assert.equal(net.nodes[0].status[id], OK);
  const a = from(net.nodes[3]).find((p) => p.data.portnum === 5 && p.from === ME + 3); assert.equal(a.data.request_id, id); assert.equal(dec("Routing", a.data.payload).error_reason, 0); assert.equal(a.to, ME); assert.ok(a.hop >= 2);
});

test("MT: sin nadie que conteste reintenta tres veces, con la misma trama, y avisa", () => {
  for (const to of [ALL, 0x7777]) { const n = alone(); const id = n.send("hola", to); n.net.run(120); const p = n.new().filter((x) => x.data.portnum === 1); assert.equal(p.length, 3); assert.deepEqual(p[0], p[2]); assert.equal(p[0].hop, p[0].start); assert.equal(n.status[id], FAIL); }
});

test("MT: contesta a un nodo Meshtastic: ACK, y solo un aviso aunque repita", () => {
  const n = alone(), f = { to: ME, from: 0xabcd12, id: 77, ack: 1, data: text("hola", { bitfield: 1, xeddsa_signature: Buffer.alloc(64, 9) }) };
  let r = n.hear(f); r = r.filter((p) => p.data.portnum === 5); assert.equal(r.length, 1); assert.equal(r[0].to, 0xabcd12); assert.equal(r[0].data.request_id, 77); assert.deepEqual([...r[0].data.payload], [0x18, 0]); assert.deepEqual(texts(n), ["hola"]);
  r = n.hear(f).filter((p) => p.data.portnum === 5); assert.equal(r.length, 1, "lo repite: el ACK se perdio"); assert.deepEqual(texts(n), ["hola"]);
  assert.equal(n.hear({ ...f, hop: 1 }).length, 0, "una copia reenviada no se contesta");
  assert.equal(n.hear({ to: ME, from: 0xabcd12, data: text("sin acuse") }).length, 0); assert.equal(texts(n).at(-1), "sin acuse");
  r = n.hear({ to: ME, from: 0xabcd12, ack: 1, ch: "Otro", data: text("?") }); assert.equal(dec("Routing", r[0].data.payload).error_reason, 6, "NO_CHANNEL");
  r = n.hear({ to: ME, from: 0xabcd12, data: { portnum: 34, payload: Buffer.from("x"), want_response: 1 } }); assert.equal(dec("Routing", r[0].data.payload).error_reason, 8, "NO_RESPONSE");
});

test("MT: ACK y NAK de un nodo Meshtastic", () => {
  for (const [payload, st] of [[enc("Routing", { error_reason: 0, ack_proof: Buffer.alloc(8, 3) }), OK], [Buffer.alloc(0), OK], [enc("Routing", { error_reason: 6 }), FAIL]]) { const n = alone(); const id = n.send("hola", 0xbeef01); n.net.run(1.5); n.hear({ to: ME, from: 0xbeef01, data: { portnum: 5, payload, request_id: id } }, 3); assert.equal(n.status[id], st); }
  { const n = alone(), id = n.send("hola", 0xbeef01); n.net.run(1.5); n.hear({ to: ME, from: 0xbeef99, data: { portnum: 5, payload: enc("Routing", { error_reason: 0 }), request_id: id } }, 1); assert.equal(n.status[id], undefined, "el ACK de otro no vale"); }
});

test("MT: un directo que alguien reenvia no se repite, pero falta el ACK del destinatario", () => {
  const n = alone(), id = n.send("hola", 0xbeef01); n.net.run(1.5); const [p] = n.new(); n.receive(frame({ to: p.to, from: ME, id, hop: 2, ack: 1, relay: 9, data: text("hola", { bitfield: 0 }) })); n.net.run(3); assert.equal(n.status[id], undefined); assert.equal(n.new().filter((x) => x.id === id).length, 0); n.net.run(90); assert.equal(n.status[id], FAIL); assert.equal(n.new().filter((x) => x.id === id).length, 0);
});

test("MT: no toca lo cifrado, lo que viene de MQTT ni lo de nodos sin licencia", () => {
  const n = alone(); let seed = 5; const noise = (k) => Buffer.from(Array.from({ length: k }, () => (seed = (Math.imul(seed, 69069) + 1) >>> 0) >>> 24));
  for (let i = 0; i < 300; i++) { n.receive(frame({ from: 0x900 + i, raw: noise(8 + (i % 60)) })); } n.net.run(60); assert.equal(n.new().filter((p) => p.from !== ME).length, 0); assert.deepEqual(texts(n), []);
  assert.deepEqual(n.hear({ mqtt: 1, data: text("internet") }), []); assert.deepEqual(texts(n), []);
  const user = (lic) => ({ portnum: 4, payload: enc("User", { id: Buffer.from("!000a0001"), long_name: Buffer.from("Pepe"), short_name: Buffer.from("PP"), hw_model: 43, ...(lic ? { is_licensed: 1 } : {}), role: 1 }) });
  assert.equal(n.hear({ from: 0xa0001, data: user(false) }).filter((p) => p.from !== ME).length, 0); assert.deepEqual(n.hear({ from: 0xa0001, to: ME, ack: 1, data: text("hola") }), []); assert.deepEqual(n.hear({ from: 0xa0001, data: text("hola a todos") }), []); assert.deepEqual(texts(n), []);
  n.hear({ from: 0xa0001, data: user(true) }, 20); assert.equal(n.names()[0xa0001].name, "Pepe"); assert.equal(n.hear({ from: 0xa0001, data: text("ya con licencia") }).filter((p) => p.from === 0xa0001).length, 1); assert.deepEqual(texts(n), ["ya con licencia"]);
});

test("MT: reenvia lo que no entiende tal cual, aunque no tenga el canal", () => {
  const n = alone(), f = { from: 0x44, hop: 5, start: 6, ch: "Otro", data: { portnum: 256 - 1, payload: Buffer.from([1, 2, 3]), dest: 5, source: 6, reply_id: 7, emoji: 1, bitfield: 1 } }, [p] = n.hear(f);
  assert.deepEqual({ ...p, L: 0 }, { ...parse(frame({ ...f, id: p.id })), hop: 4, relay: 255, L: 0 });
  const big = n.hear({ data: text("y".repeat(228)) }, 20)[0]; assert.equal(big.data.payload.length, 228); assert.equal(texts(n).at(-1).length, 200);
  assert.deepEqual(n.hear({ hop: 0, data: text("ultimo salto") }), []); assert.equal(texts(n).at(-1), "ultimo salto");
  assert.deepEqual(alone({ role: MUTE }).hear({ data: text("mudo") }), []);
});

test("MT: siguiente salto: solo reenvia si se lo piden a el, y ayuda si el otro falla", () => {
  const n = alone(), f = { from: 0x44, to: 0x9999, id: 501, ack: 1, data: text("via") }; assert.deepEqual(n.hear({ ...f, next: 0x31 }), []); const [p] = n.hear({ ...f, hop: 2, next: 0, relay: 0x44 }); assert.equal(p.hop, 1); assert.deepEqual(n.hear({ ...f, hop: 2, relay: 0x45 }), []);
  n.hear({ ...f, id: 504, next: 0x31 }); assert.deepEqual(n.hear({ ...f, id: 504, hop: 2, relay: 0x31 }), [], "ya lo ha hecho el otro");
  const [q] = n.hear({ ...f, id: 502, next: 255 }); assert.equal(q.next, 0); assert.equal(q.hop, 2);
  const [a] = n.hear({ ...f, id: 503, to: ME, ack: 0, hop: 2, next: 255 }); assert.equal(a.data.portnum, 5); assert.equal(a.hop, 0, "ACK solo para el vecino");
});

test("MT: si otro lo reenvia antes, el cliente se calla y el ROUTER no; una copia con mas saltos mejora la mia", () => {
  for (const [role, count] of [[CLIENT, 0], [ROUTER, 1]]) { const n = alone({ role }), f = { from: 0x44, id: 600, data: text("eco") }; n.receive(frame(f)); n.receive(frame({ ...f, hop: 2, relay: 7 })); n.net.run(8); assert.equal(n.new().length, count); }
  const n = alone(), f = { from: 0x44, id: 601, start: 5, data: text("eco") }; n.receive(frame({ ...f, hop: 1 })); n.receive(frame({ ...f, hop: 4 })); n.net.run(8); assert.deepEqual(n.new().map((p) => p.hop), [3]);
  n.receive(frame({ ...f, id: 602, hop: 5 })); n.net.run(8); assert.equal(n.new().length, 1); n.receive(frame({ ...f, id: 602, hop: 5 })); n.net.run(8); assert.equal(n.new().length, 1, "quien lo escribio insiste: se vuelve a reenviar"); assert.equal(texts(n).filter((x) => x === "eco").length, 2);
});

test("MT: aprende el siguiente salto con la respuesta, y si deja de valer vuelve a mandarlo por todos", () => {
  const net = line(4); net.run(1500); const [a, b, c, d] = net.nodes, dm = (to, s = 90) => { const m = a.sent.length, id = a.send("hola", to); net.run(s); assert.equal(a.status[id], OK); return from(a, m).filter((p) => p.id === id); };
  assert.deepEqual(dm(d.id).map((p) => p.next), [0]); assert.equal(a.next(d.id), 1, "por el primero"); assert.deepEqual(dm(d.id).map((p) => p.next), [1]); assert.equal(d.inbox.length, 2);
  dm(b.id); assert.equal(a.next(b.id), 1, "un vecino: el mismo");
  // rombo: 0-1-3 y 0-2-3. Se aprende uno de los dos caminos y se corta
  const r = new Net(4, [[0, 1], [0, 2], [1, 3], [2, 3], [1, 2]], { bps: 1200, nodes: [0, 1, 2, 3].map((i) => spec(i)) }); r.run(1500); const n = r.nodes[0]; for (let i = 0; i < 12 && !n.next(ME + 3); i++) { n.send("uno", ME + 3); r.run(60); } const via = n.next(ME + 3); assert.ok(via === 1 || via === 2);
  let m = n.sent.length; n.send("dos", ME + 3); r.run(60); assert.equal(from(n, m).find((p) => p.data.portnum === 1).next, via); assert.equal(from(r.nodes[3 - via], 0).filter((p) => p.data.payload?.toString() === "dos").length, 0, "el otro no gasta aire");
  for (let i = 0; i < 4; i++) r.link[via][i] = r.link[i][via] = null; m = n.sent.length; const id = n.send("tres", ME + 3); r.run(90); assert.equal(n.status[id], OK); assert.deepEqual(from(n, m).filter((p) => p.id === id).map((p) => p.next), [via, via, 0]); assert.equal(r.nodes[3].inbox.at(-1).text, "tres"); assert.equal(n.next(ME + 3), 3 - via, "y aprende el nuevo");
});

test("MT: una copia reenviada no aleja a un vecino", () => { const n = alone(), f = { from: 0x44, id: 9, data: text("eco") }; n.receive(frame(f)); n.receive(frame({ ...f, hop: 2, relay: 7 })); assert.equal(n.names()[0x44].hops, 0); n.receive(frame({ ...f, id: 10, hop: 2, relay: 7 })); assert.equal(n.names()[0x44].hops, 1); });

test("MT: si dos vecinos acaban en el mismo byte no se usa el siguiente salto", () => {
  const n = alone(); for (const f of [0x111, 0x211]) n.hear({ from: f, start: 3, hop: 3, data: { portnum: 3, payload: Buffer.alloc(0) } }); const id = n.send("x", 0x111); n.net.run(1.5); n.hear({ to: ME, from: 0x111, relay: 0x11, data: { portnum: 5, payload: enc("Routing", { error_reason: 0 }), request_id: id } }, 3); assert.equal(n.status[id], OK); assert.equal(n.next(0x111), 0x11); n.new(); n.send("y", 0x111); n.net.run(1.5); assert.equal(n.new().find((p) => p.data.portnum === 1).next, 0);
});

test("MT: las reacciones no se muestran, pero se confirman y se reenvian; las respuestas se leen", () => {
  const n = alone(), like = { portnum: 1, payload: Buffer.from("👍"), reply_id: 9, emoji: 1 }; const [p] = n.hear({ data: like }); assert.equal(p.data.emoji, 1); assert.equal(p.data.reply_id, 9); assert.equal(n.hear({ to: ME, ack: 1, data: like })[0].data.portnum, 5); assert.deepEqual(texts(n), []); n.hear({ data: text("vale", { reply_id: 9 }) }); assert.deepEqual(texts(n), ["vale"]);
});

test("MT: traceroute entre radios, de ida y vuelta", () => {
  const net = line(4); net.run(1500); const n = net.nodes[0]; const id = n.trace(ME + 3); net.run(80); assert.equal(n.status[id], OK); assert.deepEqual(texts(n), ["EA1ABA>EA1ABB>EA1ABC>EA1ABD>EA1ABC>EA1ABB>EA1ABA"]);
  const last = from(net.nodes[1]).filter((p) => p.data.portnum === 70 && p.data.request_id === id)[0], r = dec("RouteDiscovery", last.data.payload); assert.deepEqual(r.route, [ME + 1, ME + 2]); assert.deepEqual(r.route_back, [ME + 2, ME + 1]); assert.deepEqual(r.snr_towards, [-128, -128, -128]); assert.deepEqual(r.snr_back, [-128, -128]);
});

test("MT: traceroute con nodos Meshtastic", () => {
  const n = alone(), req = (o) => ({ from: 0x44, id: ++serial, ack: 1, data: { portnum: 70, payload: enc("RouteDiscovery", o), want_response: 1, bitfield: 3 } });
  let [p] = n.hear({ ...req({}), to: ME }); assert.equal(p.data.portnum, 70); assert.equal(p.to, 0x44); assert.deepEqual(dec("RouteDiscovery", p.data.payload), { snr_towards: [-128] });
  [p] = n.hear({ ...req({ route: [0x55], snr_towards: [24, -30] }), to: 0x9999, hop: 1 }); assert.deepEqual(dec("RouteDiscovery", p.data.payload), { route: [0x55, ALL, ME], snr_towards: [24, -30, -128] }, "anota el salto que falta"); assert.equal(p.data.want_response, 1); assert.equal(p.from, 0x44);
  [p] = n.hear({ from: 0x9999, to: 0x44, data: { portnum: 70, payload: enc("RouteDiscovery", { route: [ME], snr_towards: [20, 21] }), request_id: 55, bitfield: 0 } }); assert.deepEqual(dec("RouteDiscovery", p.data.payload), { route: [ME], snr_towards: [20, 21], route_back: [ME], snr_back: [-128] }); assert.equal(p.data.request_id, 55);
  // rutas llenas: ni se sale de la memoria ni deja de reenviar
  const full = { route: Array(8).fill(1), snr_towards: Array(8).fill(-9), route_back: Array(8).fill(2), snr_back: Array(8).fill(-9) }; assert.equal(n.hear({ from: 0x9999, to: 0x44, data: { portnum: 70, payload: enc("RouteDiscovery", { ...full, snr_back: [], route_back: [] }), request_id: 56 } }).filter((p) => p.from !== ME).length, 1); n.hear({ ...req({ ...full, snr_back: Array(8).fill(4) }), to: ME }); n.hear({ from: 0x44, to: ME, data: { portnum: 70, payload: enc("RouteDiscovery", { ...full, snr_back: Array(8).fill(4) }), request_id: 57 } }); assert.ok(texts(n).at(-1).length <= 200);
});

test("MT: no manda telemetria ni posicion propias, pero lee las de los demas", () => {
  const n = alone(); n.net.run(6000); assert.deepEqual([...new Set(n.new().map((p) => p.data.portnum))], [4]);
  for (const port of [3, 67]) { const [p] = n.hear({ from: 0x44, to: ME, data: { portnum: port, payload: Buffer.alloc(0), want_response: 1 } }); assert.equal(p.data.portnum, 5); assert.equal(dec("Routing", p.data.payload).error_reason, 8, "NO_RESPONSE"); }
  assert.equal(n.hear({ from: 0x44, data: { portnum: 67, payload: enc("Telemetry", { device_metrics: enc("DeviceMetrics", { battery_level: 50 }) }) } }).filter((p) => p.from === 0x44).length, 1, "y las reenvia");
  const loc = (lat, lon) => { n.hear({ from: 0x44, data: { portnum: 3, payload: enc("Position", { latitude_i: Math.round(lat * 1e7), longitude_i: Math.round(lon * 1e7), altitude: 600, precision_bits: 32 }) } }, 3); return n.locator(0x44); };
  for (const [lat, lon, want] of [[40.4168, -3.7038, "IN80dk"], [51.4779, -0.0015, "IO91xl"], [-33.8568, 151.2153, "QF56od"], [41.714775, -72.727260, "FN31pr"], [-54.8, -68.3, "FD55ue"], [89.99, 179.99, "RR99xx"], [-89.99, -179.99, "AA00aa"]]) assert.equal(loc(lat, lon), want, `${lat} ${lon}`);
  n.hear({ from: 0x44, data: { portnum: 67, payload: enc("Telemetry", { time: 9, device_metrics: enc("DeviceMetrics", { battery_level: 88, voltage: 0x40800000 }) }) } }, 3); assert.equal(n.battery(0x44), 88);
});

test("MT: acentos, enyes y emojis", () => {
  const n = alone(); n.hear({ data: text("¡Ñandú está aquí! ¿Sí? 👍 €\nfin") }); assert.equal(texts(n)[0], "!\xd1andu esta aqui! ?Si? ? ? fin");
  n.send("ma\xf1ana"); n.net.run(3); assert.equal(n.new().find((p) => p.data.portnum === 1).data.payload.toString("utf8"), "mañana");
});

test("MT: tramas dañadas, cortas o imposibles no hacen nada", () => {
  const n = alone(), good = frame({ data: text("bien") }); for (let i = 0; i < (good[0] + 3) * 8; i += 3) { const b = Buffer.from(good); b[i >> 3] ^= 1 << (i & 7); n.receive(b); } for (const L of [0, 5, 16, 17, 254, 255]) { const b = Buffer.alloc(256); b[0] = L; n.receive(b); } n.net.run(5); assert.deepEqual(texts(n), []);
  let seed = 11; const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16; const ports = [1, 3, 4, 5, 10, 67, 70, 99];
  for (let i = 0; i < 1500; i++) { const body = enc("Data", { portnum: ports[i % 8], payload: Buffer.from(Array.from({ length: rnd() % 200 }, () => rnd() & 255)), ...(i % 3 ? { request_id: rnd() } : {}), want_response: i & 1 }); if (i % 5 === 0) body[rnd() % body.length] = rnd(); n.receive(frame({ from: 0x700 + (i % 50), to: i % 2 ? ME : ALL, ack: i & 1, raw: body, next: i % 7 ? 0 : 255 })); if (i % 40 === 0) n.net.run(1); } n.net.run(20); for (const p of n.new()) assert.ok(p.L <= 253);
});

// ---------------------------------------------------------------- la radio completa

class Mt extends Radio {
  static elf = loadElf(fs.readFileSync(process.env.APP_MT_ELF));
  static shots = [];
  svc(n, c) { if (n === 16) c.r[0] = 19; else if (n < 16) super.svc(n, c); }
  static with(call, seed, o) { const r = new Mt(undefined, seed, o); r.enter(); r.key(K.MENU); r.typeCall(call); r.key(K.MENU); r.key(K.EXIT); return r; }
  typeCall(s) { for (const ch of s) { if (/\d/.test(ch)) this.key(+ch, true); else this.type(ch.toLowerCase()); this.pause(); } }
  // como llega de un SX126x: sin relleno, y luego ruido
  hear(b) { assert.ok(this.listening, "el receptor FSK debe estar activo"); const full = Buffer.alloc(256, 0xa5); b.copy(full); this.cpu.call("T_Interrupt", BIT.SYNC); this.reset = false; for (let i = 0; i < 256 && this.listening; i += 8) { for (let j = 0; j < 8; j += 2) this.rx.push(full.readUInt16LE(i + j)); this.cpu.call("T_Interrupt", BIT.FULL); if (this.reset) return; } }
  write(r, v) { if (r === 0x59 && v & 0x4000) this.reset = true; super.write(r, v); }
  get messages() { const n = this.cpu.bytes(this.cpu.sym.gMeshMessageCount, 1)[0], o = []; for (let i = 0; i < n; i++) { const a = this.cpu.sym.gMeshMessages + i * 220, b = Buffer.from(this.cpu.bytes(a, 220)); o.push({ mine: !b.readUInt32LE(4), status: b[13], direct: !!b[15], text: this.str(a + 16, 201) }); } return o; }
  get text() { return this.str(this.cpu.sym.gMeshUi + 8, 201); }
  get id() { return this.eeprom.readUInt32LE(0x1c04); }
}
const regs = fs.readFileSync(new URL("../driver/bk4819-regs.h", import.meta.url), "utf8"), bit = (n) => 1 << Number(new RegExp(`BK4819_REG_02_SHIFT_${n}\\s+(\\d+)`).exec(regs)[1]);
const BIT = { SYNC: bit("FSK_RX_SYNC"), FULL: bit("FSK_FIFO_ALMOST_FULL") };

test("MT: la radio usa el sync de los modos GFSK y oye tramas de un SX126x, largas y cortas", () => {
  for (const modem of [2, 5, 6, 7, 8]) {
    const r = Mt.with("ea1abc-7", 3, { modem }); assert.deepEqual([r.reg[0x5a], r.reg[0x5b]], [0x2d4b, 0xd493]); assert.equal(r.reg[0x5c] & 0x40, 0, "sin CRC del chip"); assert.equal(r.reg[0x59] & 0x2000, 0, "sin mezclador de bits");
    for (const s of ["a", "ab", "abc", "abcd", "abcde", "abcdef", "abcdefg", "abcdefgh", "z".repeat(190)]) { const f = frame({ ch: "Publico", data: text(s) }); r.hear(f.subarray(0, f[0] + 3)); assert.equal(r.messages.at(-1).text, s); r.run(1.2); }
    // una dañada no deja sorda a la radio
    const bad = frame({ ch: "Publico", data: text("mal") }); bad[20] ^= 4; r.hear(bad); assert.ok(r.listening); r.hear(frame({ ch: "Publico", data: text("bien") })); assert.equal(r.messages.at(-1).text, "bien");
  }
});

test("MT: charla, ruta y datos entre dos radios; pantallas", () => {
  const a = Mt.with("ea1abc-7", 3), b = Mt.with("ea2xyz", 9); a.run(40, [b]);
  a.key(K.F); a.draw("3. Ajustes"); a.key(K.EXIT);
  a.key(K.MENU); a.type("cq cq"); a.pause(); a.draw("2. Editor"); a.key(K.MENU); a.run(20, [b]); assert.equal(b.messages.at(-1).text.toLowerCase(), "cq cq"); assert.ok(a.messages.at(-1).mine);
  a.run(120, [b]); b.key(K.STAR); b.key(K.DOWN); b.draw("5. Nodos"); b.key(K.F); b.draw("6. Datos del nodo"); b.key(K.EXIT);
  b.key(K.STAR); b.run(25, [a]); assert.equal(b.messages.at(-1).text, "EA2XYZ>EA1ABC-7>EA2XYZ"); assert.equal(b.messages.at(-2).status, OK); b.draw("1. Ruta");
  b.key(K.STAR); b.key(K.DOWN); b.key(K.MENU); b.type("te oigo"); b.pause(); b.key(K.MENU); b.run(25, [a]); assert.equal(a.messages.at(-1).text.toLowerCase(), "te oigo"); assert.ok(a.messages.at(-1).direct); assert.equal(b.messages.at(-1).status, OK);
  b.cpu.call("T_Welcome"); Mt.shots.push(["7. Arranque", Buffer.from(b.cpu.bytes(b.cpu.sym.gFrameBuffer, 896))]);
});

test("MT: menu: las cifras eligen fila y opcion, y los canales se cambian desde la lista; pantallas", () => {
  const r = Mt.with("ea1abc", 3), e = r.eeprom, scr = () => r.cpu.bytes(r.cpu.sym.gMeshUi, 1)[0], order = [255, 0, 1, 2, 3, 8, 4, 5, 6, 7], bps = [150, 300, 450, 700, 1200, 1200, 2400, 2400, 4800, 6300];
  r.key(K.F); r.key(4); r.draw("A. Lista de modems"); r.key(K.EXIT);
  order.forEach((v, i) => { r.key(4); r.key((i + 1) % 10); assert.equal(e[0x1c12], v); assert.ok(Math.abs(r.reg[0x72] - bps[i] * 10.32444) < 1); r.key(4); assert.equal(r.cpu.bytes(r.cpu.sym.gMeshUi, 1)[0], 3); if (i === 9) r.draw("B. Lista, al final"); r.key(K.MENU); assert.equal(e[0x1c12], v, "abrir y aceptar no lo cambia"); });
  r.key(4); r.key(6); assert.equal(r.reg[0x58], 0x0301, "FSK directa a 1200"); r.key(4); r.key(5); assert.equal(r.reg[0x58] & 0xe000, 0x2000, "FFSK a 1200");
  r.key(3); r.key(5); assert.equal(e[0x1c13], 4); r.key(6); r.key(3); assert.equal(e[0x1c10], 2); r.key(7); r.draw("C. Saltos"); r.key(7); assert.equal(e[0x1c11], 7); r.key(8); assert.equal(e[0x1c03] & 2, 0); r.key(8); assert.equal(e[0x1c03] & 2, 2); r.key(9); assert.equal(e[0x1c03] & 1, 1); r.key(0); assert.equal(scr(), 3);
  r.key(1); r.key(2); r.type("sota"); r.key(K.MENU); assert.equal(scr(), 4, "vuelve a la lista"); r.draw("D. Canales"); assert.equal(e.toString("latin1", 0x1c50, 0x1c54), "SOTA"); assert.equal(e[0x1c5c], 1); r.key(K.STAR); assert.equal(e[0x1c5c], 0); r.key(K.UP); r.key(K.STAR); assert.equal(e[0x1c2c], 1, "el ultimo no se apaga"); r.key(K.STAR); r.key(K.DOWN); r.key(K.STAR); r.key(K.EXIT); assert.equal(scr(), 3); r.key(K.EXIT); assert.equal(scr(), 0);
  const ch = () => r.cpu.bytes(r.cpu.sym.gMeshUi + 1, 1)[0]; assert.equal(ch(), 0); r.key(K.UP); assert.equal(ch(), 0); r.key(K.SIDE1); assert.equal(ch(), 1, "las laterales cambian de canal"); r.key(K.SIDE2); assert.equal(ch(), 0);
});

test("MT: el teclado se bloquea y desbloquea las veces que haga falta, tambien sin haberlo bloqueado aqui", () => {
  const r = Mt.with("ea1abc", 3), writes = () => { r.key(K.MENU); const open = r.cpu.bytes(r.cpu.sym.gMeshUi, 1)[0] === 1; r.key(K.EXIT); return open; };
  for (let i = 0; i < 3; i++) { r.key(K.F, true); assert.equal(writes(), false, "bloqueado"); r.key(K.SIDE1); r.key(K.MENU, true); r.key(K.F); assert.equal(writes(), false); r.key(K.F, true); assert.equal(writes(), true, "desbloqueado"); }
  r.key(K.STAR); r.key(K.F, true); assert.equal(writes(), true, "fuera del chat no bloquea");
});

test("MT: a mas de 4800 baudios se quitan los filtros de audio, y al salir vuelven", () => {
  const tx = (r) => { const seen = [], w = r.write.bind(r); r.write = (a, v) => { if (a === 0x59 && v & 0x800) seen.push([r.reg[0x2b], r.reg[0x43]]); w(a, v); }; r.run(12); r.write = w; return seen[0]; };
  for (const [modem, rx, sent, bw] of [[7, 0x4700, 7, 0x4928], [6, 0x4000, 5, 0x3628]]) {
    const r = Mt.with("ea1abc", 3, { modem }); r.key(K.EXIT); r.reg[0x2b] = 0x4000; r.reg[0x43] = 0x3628; r.cpu.call("T_Enter"); assert.equal(r.reg[0x2b], rx); assert.equal(r.reg[0x43], bw); assert.deepEqual(tx(r), [sent, bw]); assert.equal(r.reg[0x2b], rx, "tras transmitir"); r.key(K.EXIT); assert.equal(r.reg[0x2b], 0x4000, "al salir");
  }
});

test("MT: trazar una ruta no borra lo que se estaba escribiendo", () => { const r = Mt.with("ea1abc", 3), b = Mt.with("ea2xyz", 9); r.run(20, [b]); r.key(K.MENU); r.type("adg"); r.pause(); r.key(K.EXIT); r.key(K.STAR); r.key(K.DOWN); r.key(K.STAR); assert.equal(r.messages.at(-1).text, "(ruta)"); r.key(K.MENU); assert.equal(r.text.toLowerCase(), "adg"); });

test("MT: un mensaje mas largo que la pantalla se lee entero desplazandose", () => {
  const r = Mt.with("ea1abc", 3), rows = () => { const fb = r.draw(); return [0, 1, 2, 3].map((k) => Buffer.from(Array.from({ length: 128 }, (_, x) => { let v = 0; for (let y = 0; y < 8; y++) { const yy = 9 + k * 9 + y; v |= ((fb[(yy >> 3) * 128 + x] >> (yy & 7)) & 1) << y; } return v; })).toString("hex")); };
  const s = Array.from({ length: 200 }, (_, i) => String.fromCharCode(97 + ((i * 7 + (i >> 3)) % 26))).join(""); r.hear(frame({ ch: "Publico", data: text(s) })); r.draw("8. Mensaje largo"); const seen = new Set(rows()); for (let i = 0; i < 12; i++) { r.key(K.UP); rows().forEach((x) => seen.add(x)); } assert.equal(seen.size, Math.ceil((200 + 6) / 18), "todas las lineas, y ninguna mas");
  const top = rows(); r.key(K.UP); assert.deepEqual(rows(), top, "se queda en el tope"); r.key(K.DOWN, true); assert.notDeepEqual(rows(), top, "mantenida tambien"); for (let i = 0; i < 12; i++) r.key(K.DOWN); assert.equal(r.cpu.bytes(r.cpu.sym.gMeshUi + 2, 1)[0], 0);
});

test("MT: se puede escribir hasta el limite, y el cursor siempre se ve", () => {
  const r = Mt.with("ea1abc", 3), b = Mt.with("ea2xyz", 9); r.run(20, [b]); r.key(K.MENU); r.key(K.STAR); r.key(K.STAR); for (let i = 0; i < 205; i++) r.key(i % 10); assert.equal(r.text.length, 200); r.draw("9. Editor lleno"); r.key(K.MENU); r.run(20, [b]); assert.equal(b.messages.at(-1).text, r.messages.at(-1).text); assert.equal(b.messages.at(-1).text.length, 200);
});

test("MT: sin indicativo no transmite", () => { const r = new Mt(undefined, 5), b = Mt.with("ea2xyz", 9); r.enter(); let sent = 0; const w = r.write.bind(r); r.write = (a, v) => { if (a === 0x59 && v & 0x800) sent++; w(a, v); }; r.run(60, [b]); r.key(K.STAR); r.key(K.DOWN); r.key(K.STAR); r.run(5, [b]); assert.equal(sent, 0); });

test("MT: capturas de pantalla", () => { if (process.env.SHOTS_MT) savePng(path.resolve(process.env.SHOTS_MT), Mt.shots); });
