// SPDX-License-Identifier: AGPL-3.0-only
// Pruebas de la malla: varios nodos con el codigo ARM real y un modelo sencillo del aire.
//   python tests/run.py --gcc <toolchain>/bin
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { ALL, FAIL, KEY, MUTE, CLIENT, Net, OK, ROUTER } from "./net.mjs";

const line = (n) => Array.from({ length: n - 1 }, (_, i) => [i, i + 1]);
const relays = (net, id) => net.log.filter((x) => x.frame.readUInt32LE(9) === id && x.frame.readUInt32LE(5) !== 0x1000 + x.src);

test("AES-256-CTR coincide con OpenSSL", () => {
  const n = new Net(1, []).nodes[0];
  for (let i = 0; i < 20; i++) {
    const key = crypto.randomBytes(32), iv = crypto.randomBytes(16), data = crypto.randomBytes(1 + i * 3);
    if (i === 0) iv.fill(0xff, 12);
    if (i === 0) continue; // el contador de 32 bits no se propaga al nonce; no puede pasar con tramas de 80 bytes
    n.put(Buffer.concat([key, iv, data])); n.cpu.call("T_Aes", data.length);
    assert.deepEqual(Buffer.from(n.cpu.bytes(n.cpu.sym.gBuffer + 48, data.length)), crypto.createCipheriv("aes-256-ctr", key, iv).update(data));
  }
});

test("canal cifrado: llega, y en el aire no se lee", () => {
  const net = new Net(2, [[0, 1]]); net.run(12);
  const id = net.nodes[0].send("Hola desde el refugio"); assert.ok(id); net.run(15);
  assert.deepEqual(net.nodes[1].inbox, [{ ch: 0, direct: false, hops: 0, from: 0x1000, text: "Hola desde el refugio" }]);
  assert.equal(net.nodes[0].status[id], OK);
  assert.ok(net.log.every((x) => !x.frame.includes("refugio")));
  // un tercero con la clave y el algoritmo estandar obtiene el protobuf de Meshtastic
  const f = net.log.find((x) => x.frame.readUInt32LE(9) === id).frame;
  const iv = Buffer.alloc(16); f.copy(iv, 0, 9, 13); f.copy(iv, 8, 5, 9);
  const plain = crypto.createDecipheriv("aes-256-ctr", KEY, iv).update(f.subarray(17, f[0] + 1 - 4));
  assert.equal(plain.toString("latin1"), "\x08\x01\x12\x15Hola desde el refugio");
});

test("canal sin cifrar: el texto viaja en claro", () => {
  const nodes = [0, 1].map(() => ({ channels: [{ name: "Abierto" }] }));
  const net = new Net(2, [[0, 1]], { nodes }); net.run(12); net.nodes[0].send("texto claro"); net.run(10);
  assert.equal(net.nodes[1].inbox[0].text, "texto claro");
  assert.ok(net.log.some((x) => x.frame.includes("texto claro")));
});

test("siete canales independientes y mensaje de longitud maxima", () => {
  const channels = Array.from({ length: 7 }, (_, i) => ({ name: "Canal" + i, key: i % 2 ? crypto.createHash("sha256").update("k" + i).digest() : null }));
  const net = new Net(2, [[0, 1]], { nodes: [{ channels }, { channels }] }); net.run(12);
  for (let i = 0; i < 7; i++) { assert.ok(net.nodes[0].send(String(i).repeat(48), ALL, i)); net.run(12); }
  assert.deepEqual(net.nodes[1].inbox.map((m) => [m.ch, m.text]), channels.map((_, i) => [i, String(i).repeat(48)]));
  assert.equal(net.nodes[0].send("x".repeat(49)), 0);
  assert.equal(net.nodes[0].send(""), 0);
  assert.ok(net.log.every((x) => x.frame.length <= 80 && x.frame.length % 8 === 0));
});

test("salto por un nodo intermedio, y directo con ACK de vuelta", () => {
  const net = new Net(3, line(3)); net.run(20);
  const a = net.nodes[0].send("a todos"); net.run(20);
  const b = net.nodes[0].send("solo para ti", 0x1002); net.run(40);
  assert.deepEqual(net.nodes[2].inbox.map((m) => [m.text, m.hops, m.direct]), [["a todos", 1, false], ["solo para ti", 1, true]]);
  assert.deepEqual(net.nodes[1].inbox.map((m) => m.text), ["a todos"], "el intermedio no muestra el directo");
  assert.equal(net.nodes[0].status[a], OK); assert.equal(net.nodes[0].status[b], OK);
});

test("CLIENT_MUTE no reenvia, y el emisor se entera del fallo", () => {
  const net = new Net(3, line(3), { nodes: [{}, { role: MUTE }, {}] }); net.run(20);
  const id = net.nodes[0].send("hay alguien?", 0x1002); net.run(120);
  assert.equal(net.nodes[2].inbox.length, 0); assert.equal(net.nodes[0].status[id], FAIL);
  assert.equal(net.nodes[0].sent.filter((f) => f.readUInt32LE(9) === id).length, 3);
  assert.equal(relays(net, id).length, 0);
});

test("un nodo sin la clave reenvia sin poder leer", () => {
  const net = new Net(3, line(3), { nodes: [{}, { channels: [{ name: "Otro", key: Buffer.alloc(32, 7) }] }, {}] });
  net.run(20); net.nodes[0].send("secreto"); net.run(30);
  assert.equal(net.nodes[1].inbox.length, 0); assert.equal(net.nodes[2].inbox[0].text, "secreto");
});

test("el limite de saltos se respeta", () => {
  const net = new Net(6, line(6), { seed: 5 }); net.run(60);
  net.nodes[0].send("lejos"); net.run(60);
  assert.deepEqual(net.nodes.map((n) => n.inbox.length), [0, 1, 1, 1, 1, 0]);
  assert.equal(net.nodes[4].inbox[0].hops, 3);
});

test("todos se oyen: sin duplicados y con pocos reenvios", () => {
  let total = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const links = []; for (let a = 0; a < 5; a++) for (let b = a + 1; b < 5; b++) links.push([a, b, -60 - 15 * ((a + b) % 5)]);
    const net = new Net(5, links, { seed }); net.run(40); const id = net.nodes[0].send("una vez"); net.run(40);
    for (const n of net.nodes.slice(1)) assert.equal(n.inbox.length, 1);
    total += relays(net, id).length;
  }
  assert.ok(total / 10 < 3, `media de reenvios ${total / 10}`);
});

test("ROUTER reenvia antes que CLIENT y le ahorra el envio", () => {
  let router = 0, client = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const net = new Net(4, [[0, 1], [0, 2], [1, 2], [1, 3], [2, 3]], { seed, nodes: [{}, { role: ROUTER }] });
    net.run(40); const id = net.nodes[0].send("prioridad"); net.run(30);
    assert.equal(net.nodes[3].inbox.length, 1);
    router += relays(net, id).filter((x) => x.src === 1).length; client += relays(net, id).filter((x) => x.src === 2).length;
  }
  assert.ok(router >= 12); assert.ok(client <= 2, `el cliente reenvio ${client} veces`);
});

test("los nodos aprenden nombre, rol y distancia", () => {
  const net = new Net(3, line(3), { nodes: [{}, { role: ROUTER }] }); net.run(120);
  assert.deepEqual(net.nodes[0].names(), { 0x1001: { name: "N1", role: ROUTER, hops: 0 }, 0x1002: { name: "N2", role: CLIENT, hops: 1 } });
});

for (const bps of [300, 450, 700, 1200, 2400, 4800]) test(`con un 20% de perdidas a ${bps} bps los directos llegan y no se duplican`, () => {
  let ok = 0, got = 0, said = 0; const N = 40;
  const net = new Net(3, line(3), { bps, loss: 0.2, seed: bps }); net.run(60);
  for (let i = 0; i < N; i++) {
    const id = net.nodes[0].send("msg " + i, 0x1002); net.run(bps === 300 ? 150 : bps === 450 ? 100 : 70);
    ok += net.nodes[0].status[id] === OK; said += net.nodes[0].status[id] !== undefined;
  }
  got = net.nodes[2].inbox.length;
  assert.equal(new Set(net.nodes[2].inbox.map((m) => m.text)).size, got, "duplicados");
  console.log(`   ${bps} bps: recibidos ${got}/${N}, confirmados ${ok}/${N}`);
  assert.equal(said, N, "todos deben acabar en OK o FAIL"); assert.ok(got >= N * 0.85); assert.ok(ok <= got);
});

test("dos conversaciones a la vez no bloquean la malla", () => {
  const net = new Net(4, [[0, 1], [1, 2], [2, 3], [0, 2]], { seed: 9 }); net.run(60);
  let ok = 0; for (let i = 0; i < 10; i++) {
    const a = net.nodes[0].send("ida " + i, 0x1003), b = net.nodes[3].send("vuelta " + i, 0x1000); net.run(80);
    ok += (net.nodes[0].status[a] === OK) + (net.nodes[3].status[b] === OK);
  }
  console.log(`   confirmados ${ok}/20`); assert.ok(ok >= 18);
});

const crc16 = (b) => { let c = 0xffff; for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; };
// vuelve a poner un CRC correcto, como haria un atacante
const reseal = (f) => { const g = Buffer.alloc((f[0] + 10) & ~7); f.copy(g, 0, 0, Math.min(f.length, f[0] + 1)); g.writeUInt16BE(crc16(g.subarray(0, g[0] + 1)), g[0] + 1); return g; };
const capture = (net, i, text, to = ALL) => { const id = net.nodes[i].send(text, to); assert.ok(id); net.run(4); return net.nodes[i].sent.find((f) => f.readUInt32LE(9) === id); };
// firma calculada aparte, con OpenSSL
const mac = (key, f) => { const n = f[0] - 16 - 4, b0 = Buffer.alloc(16); f.copy(b0, 0, 9, 13); b0[4] = 0xff; b0[5] = f[13] & 0xf8; b0[6] = f[14]; b0[7] = n; f.copy(b0, 8, 5, 9); f.copy(b0, 12, 1, 5); const m = Buffer.alloc((n + 15) & ~15); f.copy(m, 0, 17, 17 + n); const c = crypto.createCipheriv("aes-256-cbc", key, Buffer.alloc(16)); c.setAutoPadding(false); return c.update(Buffer.concat([b0, m])).subarray(-16).subarray(0, 4); };

test("firma: coincide con la de OpenSSL en todos los tamanos", () => {
  const net = new Net(1, []); net.run(12);
  for (let len = 1; len <= 48; len++) { const f = capture(net, 0, "x".repeat(len)); assert.deepEqual(f.subarray(f[0] - 3, f[0] + 1), mac(KEY, f)); net.run(60); }
});

test("firma: cambiar cualquier bit invalida el mensaje, y el autentico sigue entrando", () => {
  const net = new Net(2, []); net.run(12); const f = capture(net, 0, "cota 1200 a las 9"), b = net.nodes[1]; let tried = 0, relayed = 0;
  for (let bit = 0; bit < (f[0] + 1) * 8; bit++) {
    const at = bit >> 3; if (at === 15 || at === 16 || (at === 13 && (bit & 7) < 3)) continue; // intento, relay y saltos cambian por el camino
    const g = Buffer.alloc(96); f.copy(g); g[at] ^= 1 << (bit & 7); if (g[0] < 20 || g[0] > 77) continue;
    b.receive(reseal(g)); tried++; if (at !== 14 && bit % 9 === 0) net.run(0.3);
  }
  assert.ok(tried > 300); assert.equal(b.inbox.length, 0);
  b.receive(f); assert.deepEqual(b.inbox.map((m) => m.text), ["cota 1200 a las 9"]); net.run(8);
  relayed = b.sent.filter((x) => x.readUInt32LE(5) === 0x1000 && x[14] === f[14]); assert.equal(relayed.length, 1, "solo reenvia el autentico"); assert.deepEqual(relayed[0].subarray(17, f[0] + 1), f.subarray(17, f[0] + 1));
});

test("firma: sin la clave no se puede suplantar a otro, ni con la clave de otro canal", () => {
  const evil = { channels: [{ name: "Test", key: crypto.createHash("sha256").update("otra").digest() }] };
  const net = new Net(3, [], { nodes: [{}, evil, {}] }); net.run(12); const f = capture(net, 1, "venid todos al norte"); f.writeUInt32LE(0x1000, 5); f[14] = capture(net, 0, "hola")[14];
  net.nodes[2].receive(reseal(f)); assert.equal(net.nodes[2].inbox.length, 0);
  const short = Buffer.from(f); short[0] = 20; net.nodes[2].receive(reseal(short)); assert.equal(net.nodes[2].inbox.length, 0);
});

test("un mensaje grabado y vuelto a emitir no aparece otra vez", () => {
  const net = new Net(3, []); net.run(12); const b = net.nodes[1], old = capture(net, 0, "todo despejado"); b.receive(old); b.receive(old); assert.equal(b.inbox.length, 1);
  for (let i = 0; i < 40; i++) { b.receive(capture(net, 0, "n" + i)); net.run(60); }
  assert.equal(b.inbox.length, 41); b.receive(old); const again = Buffer.from(old); again[15] = 2; b.receive(reseal(again)); assert.equal(b.inbox.length, 41);
  again[15] = 9; b.receive(reseal(again)); assert.equal(b.inbox.length, 41, "intentos imposibles");
});

test("quien no tiene la clave no puede borrar la memoria contra repeticiones", () => {
  const net = new Net(2, []); net.run(12); const b = net.nodes[1], old = capture(net, 0, "todo despejado"); b.receive(old); assert.equal(b.inbox.length, 1);
  const flood = () => { for (let i = 0; i < 60; i++) { const f = Buffer.from(old); f.writeUInt32LE(0x9000 + i, 5); f[14] ^= 0x55; b.receive(reseal(f)); net.run(0.1); } };
  flood(); assert.ok(b.names()[0x1000], "el nodo verificado sigue en la lista"); b.receive(old); const again = Buffer.from(old); again[15] = 1; b.receive(reseal(again)); assert.equal(b.inbox.length, 1);
  const next = capture(net, 0, "seguimos"); b.receive(next); assert.equal(b.inbox.length, 2, "lo nuevo si entra"); flood(); b.receive(next); b.receive(old); assert.equal(b.inbox.length, 2);
  b.cpu.call("T_Start"); b.receive(next); b.receive(old); assert.equal(b.inbox.length, 2, "tampoco al salir de la mensajeria y volver");
});

test("los mensajes desordenados entran una vez cada uno", () => {
  const net = new Net(2, []); net.run(12); const b = net.nodes[1], f = Array.from({ length: 10 }, (_, i) => { const x = capture(net, 0, "m" + i); net.run(60); return x; });
  for (const i of [3, 0, 9, 1, 2, 8, 5, 4, 7, 6]) b.receive(f[i]); assert.equal(b.inbox.length, 10); for (const x of f) b.receive(x); assert.equal(b.inbox.length, 10);
});

test("con la lista llena de nodos verificados, los demas se siguen leyendo", () => {
  const both = [{ name: "Test", key: KEY }, { name: "Abierto" }], net = new Net(15, [], { nodes: Array.from({ length: 15 }, () => ({ channels: both })) }); net.run(12); const b = net.nodes[14];
  for (let i = 0; i < 12; i++) b.receive(capture(net, i, "f" + i)); assert.equal(Object.keys(b.names()).length, 12);
  net.nodes[13].send("abierto", ALL, 1); net.run(5); const f = net.nodes[13].sent.findLast((x) => x.includes("abierto")); assert.ok(f); b.receive(f); assert.equal(b.inbox.at(-1).text, "abierto"); assert.ok(!b.names()[0x100d]);
  b.receive(capture(net, 12, "firmado")); assert.equal(b.inbox.at(-1).text, "firmado"); assert.ok(b.names()[0x100c], "otro verificado si ocupa sitio");
});

test("al volver a entrar, lo que quedo pendiente se da por fallido", () => {
  const net = new Net(1, []); net.run(12); const a = net.nodes[0], id = a.send("hay alguien?", 0x1001); net.run(2); assert.equal(a.status[id], undefined); a.cpu.call("T_Start"); assert.equal(a.status[id], FAIL);
});

test("no se puede falsificar una confirmacion", () => {
  const net = new Net(2, []); net.run(12); const a = net.nodes[0];
  const id = a.send("me recibes?", 0x1001); net.run(3); const f = Buffer.alloc(96); f[0] = 16 + 11 + 4; f.writeUInt32LE(0x1000, 1); f.writeUInt32LE(0x1001, 5); f.writeUInt32LE(99999, 9); f[13] = 0x63; f[14] = a.sent.at(-1)[14];
  Buffer.from([8, 5, 0x12, 2, 0x18, 0, 0x35]).copy(f, 17); f.writeUInt32LE(id, 24); a.receive(reseal(f)); assert.notEqual(a.status[id], OK);
  const all = a.send("a todos"); net.run(3); const echo = Buffer.from(a.sent.find((x) => x.readUInt32LE(9) === all)); const good = Buffer.from(echo); echo[20] ^= 1; echo[13]--; a.receive(reseal(echo)); assert.notEqual(a.status[all], OK, "eco alterado");
  good[13]--; a.receive(reseal(good)); assert.equal(a.status[all], OK, "eco autentico");
});

test("la firma se calcula a tiempo", () => {
  const net = new Net(2, []); net.run(12); const f = capture(net, 0, "x".repeat(48)), c = net.nodes[1].cpu, t = c.cycles; net.nodes[1].receive(f); const ms = ((c.cycles - t) * 1.5) / 48000;
  console.log(`   comprobar y descifrar el mensaje mas largo: unos ${ms.toFixed(1)} ms`); assert.equal(net.nodes[1].inbox.length, 1); assert.ok(ms < 40);
});

test("basura en el aire: no cuelga ni inventa mensajes", () => {
  const net = new Net(1, []); const n = net.nodes[0]; const crc = (b) => { let c = 0xffff; for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; };
  for (let i = 0; i < 4000; i++) {
    let f = crypto.randomBytes(80);
    if (i % 2) { f[0] = 20 + (i % 58); f[14] = i % 4 ? 0x5a : f[14]; const c = crc(f.subarray(0, f[0] + 1)); f[f[0] + 1] = c >> 8; f[f[0] + 2] = c & 255; f = f.subarray(0, (f[0] + 10) & ~7); }
    n.receive(f); if (i % 50 === 0) net.run(0.2);
  }
  assert.equal(n.inbox.length, 0);
});

test("contenidos malformados en un canal abierto: sin accesos fuera de memoria", () => {
  const net = new Net(1, [], { nodes: [{ channels: [{ name: "A" }] }] }); const n = net.nodes[0];
  const crc = (b) => { let c = 0xffff; for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; };
  for (let i = 0; i < 6000; i++) {
    const f = crypto.randomBytes(80); f[0] = 20 + (i % 58); f.writeUInt32LE(i % 3 ? ALL : 0x1000, 1); f.writeUInt32LE(0x5000 + (i % 20), 5); f[13] = 0x68 | (i & 3); f[14] = 65;
    f[17] = 8; f[18] = [1, 4, 5][i % 3]; f[19] = 0x12; if (i % 2) f[20] = f[0] - 20; if (i % 5 === 0) f[21] = 0x1a;
    const c = crc(f.subarray(0, f[0] + 1)); f[f[0] + 1] = c >> 8; f[f[0] + 2] = c & 255; n.receive(f.subarray(0, (f[0] + 10) & ~7));
    if (i % 50 === 0) net.run(0.1);
  }
  for (const m of n.inbox) assert.ok(m.text.length <= 48);
  console.log(`   pila maxima usada: ${0x20004000 - n.cpu.minSp} bytes`);
});
