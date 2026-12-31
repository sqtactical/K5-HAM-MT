// SPDX-License-Identifier: AGPL-3.0-only
// Varios nodos con el codigo ARM real de la malla y un modelo sencillo del aire.
import crypto from "node:crypto";
import fs from "node:fs";
import { Cpu, loadElf } from "./thumb.mjs";

export const elf = loadElf(fs.readFileSync(process.env.MESH_ELF));
export const ALL = 0xffffffff, OK = 2, FAIL = 3;
export const CLIENT = 0, MUTE = 1, ROUTER = 2;
export const KEY = crypto.createHash("sha256").update("clave de prueba").digest();

export function prng(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class Node {
  constructor(net, i, o) {
    this.net = net; this.i = i; this.id = 0x1000 + i; this.inbox = []; this.status = {}; this.txUntil = 0; this.sent = [];
    this.cpu = new Cpu(o.elf ?? elf, (n, c) => this.svc(n, c));
    const cfg = Buffer.alloc(28 + 7 * 48);
    cfg.writeUInt32LE(this.id, 0); cfg.write("N" + i, 4); cfg[12] = o.role ?? CLIENT; cfg[13] = o.hops ?? 3;
    cfg.writeUInt16LE(net.bps, 14); cfg.writeUInt32LE(1 + (i << 14), 16); cfg.writeUInt32LE((net.rnd() * 2 ** 32) >>> 0, 20);
    (o.channels ?? [{ name: "Test", key: KEY }]).forEach((c, k) => {
      const p = 24 + k * 48; cfg.write(c.name, p, 12); cfg[p + 12] = c.key ? 3 : 1; if (c.key) c.key.copy(cfg, p + 16);
    });
    this.cpu.bytes(this.cpu.sym.gMesh, 24 + 7 * 48).set(cfg.subarray(0, 24 + 7 * 48));
    if (o.ssid !== undefined) this.cpu.bytes(this.cpu.sym.gMesh + 24 + 7 * 48, 1)[0] = o.ssid;
    if (o.locator) { this.put(Buffer.from(o.locator + "\0")); this.cpu.st(this.cpu.sym.gMesh + 24 + 7 * 48 + 4, 4, this.cpu.call("T_LocParse")); }
    if (o.call) { const b = Buffer.alloc(8); b.write(o.call); this.cpu.bytes(this.cpu.sym.gMesh + 4, 8).set(b); }
    this.cpu.call("T_Start");
  }
  svc(n, c) {
    if (n === 1) c.r[0] = this.net.busy(this) ? 1 : 0;
    else if (n === 2) this.net.transmit(this, Buffer.from(c.bytes(c.r[0], c.r[1])));
    else if (n === 3) {
      const m = c.r[0]; let s = ""; for (let a = c.r[2]; c.ld(a, 1); a++) s += String.fromCharCode(c.ld(a, 1));
      this.inbox.push({ ch: m & 255, direct: !!((m >> 8) & 1), hops: m >> 16, from: c.r[1] >>> 0, text: s });
    } else if (n === 5) c.r[0] = this.net.t;
    else if (n === 4) this.status[c.r[0] >>> 0] = c.r[1];
  }
  put(b) { this.cpu.bytes(this.cpu.sym.gBuffer, 256).set(b); }
  send(text, to = ALL, ch = 0) { this.put(Buffer.from(text + "\0", "latin1")); return this.cpu.call("T_Send", ch, to | 0); }
  trace(to, ch = 0) { return this.cpu.call("T_Trace", ch, to | 0); }
  at(id) { for (let i = 0; i < 40; i++) { const b = Buffer.from(this.cpu.bytes(this.cpu.sym.gMeshNodes + i * 32, 32)); if (b.readUInt32LE(0) === id) return b; } }
  locator(id) { this.cpu.call("T_LocText", this.at(id).readUInt32LE(24)); return Buffer.from(this.cpu.bytes(this.cpu.sym.gBuffer, 6)).toString(); }
  battery(id) { return this.at(id)[28]; }
  receive(b, rssi = -80) { const x = Buffer.alloc(256); b.copy(x); this.put(x); this.cpu.call("T_Receive", b.length, rssi); }
  names() { const o = {}; for (let i = 0; i < 12; i++) { const b = Buffer.from(this.cpu.bytes(this.cpu.sym.gMeshNodes + i * 32, 32)); if (b.readUInt32LE(0)) o[b.readUInt32LE(0)] = { name: b.toString("latin1", 8, 20).split("\0")[0], role: b[20], hops: b[21] }; } return o; }
}

export class Net {
  // links: lista de [a, b, rssi]
  constructor(n, links, { bps = 1200, loss = 0, seed = 1, nodes = [] } = {}) {
    this.bps = bps; this.loss = loss; this.rnd = prng(seed); this.t = 0; this.air = []; this.log = [];
    this.link = Array.from({ length: n }, () => Array(n).fill(null));
    for (const [a, b, r = -80] of links) this.link[a][b] = this.link[b][a] = r;
    this.nodes = Array.from({ length: n }, (_, i) => new Node(this, i, nodes[i] ?? {}));
  }
  // el receptor tarda unos 50 ms en abrir el squelch
  busy(n) { return this.air.some((x) => this.link[x.src.i][n.i] !== null && this.t >= x.start + 5 && this.t < x.end); }
  transmit(n, frame) {
    const dur = 12 + Math.ceil(((frame.length + 20) * 800) / this.bps);
    const x = { src: n, start: this.t, data: this.t + dur, end: this.t + dur + 25, frame, bad: new Set() };
    this.air.push(x); this.log.push({ t: this.t, src: n.i, frame }); n.sent.push(frame); n.txUntil = x.end + 3;
  }
  run(seconds) {
    for (const end = this.t + seconds * 100; this.t < end; this.t++) {
      for (const n of this.nodes) if (this.t >= n.txUntil) n.cpu.call("T_Tick");
      for (const x of this.air) if (this.t < x.data) for (const n of this.nodes) {
        if (n === x.src || this.link[x.src.i][n.i] === null) continue;
        if (this.t < n.txUntil || this.air.some((y) => y !== x && this.link[y.src.i][n.i] !== null && this.t >= y.start && this.t < y.end)) x.bad.add(n);
      }
      for (const x of this.air.filter((x) => x.data === this.t + 1)) for (const n of this.nodes) {
        const r = this.link[x.src.i][n.i];
        if (n !== x.src && r !== null && !x.bad.has(n) && this.rnd() >= this.loss) n.receive(x.frame, r);
      }
      this.air = this.air.filter((x) => x.end > this.t + 1);
    }
  }
}
