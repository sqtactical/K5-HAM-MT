// Licensed under the Apache License, Version 2.0
// Emulador minimo de ARMv6-M (Cortex-M0): ejecuta el codigo real compilado para la radio.
// Falla ante cualquier acceso fuera de memoria o desalineado, como el chip de verdad.
export function loadElf(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u32 = (o) => v.getUint32(o, true), u16 = (o) => v.getUint16(o, true);
  if (u32(0) !== 0x464c457f) throw new Error("no es ELF");
  const segments = [];
  for (let i = 0; i < u16(44); i++) {
    const p = u32(28) + i * u16(42);
    if (u32(p) === 1 && u32(p + 16)) segments.push({ addr: u32(p + 8), data: buf.subarray(u32(p + 4), u32(p + 4) + u32(p + 16)) });
  }
  const symbols = {};
  const shoff = u32(32), shsize = u16(46), shnum = u16(48);
  for (let i = 0; i < shnum; i++) {
    const s = shoff + i * shsize;
    if (u32(s + 4) !== 2) continue;
    const str = u32(shoff + u32(s + 24) * shsize + 16);
    for (let o = u32(s + 16); o < u32(s + 16) + u32(s + 20); o += 16) {
      let n = str + u32(o), name = "";
      while (buf[n]) name += String.fromCharCode(buf[n++]);
      if (name) symbols[name] = u32(o + 4);
    }
  }
  return { segments, symbols };
}

const RAM = 0x20000000, STOP = 0xfffffffe;

export class Cpu {
  constructor(elf, onSvc, { flashSize = 0x10000, ramSize = 0x4000 } = {}) {
    this.r = new Int32Array(16);
    this.n = this.z = this.c = this.v = 0;
    this.sym = elf.symbols;
    this.onSvc = onSvc;
    this.flash = new Uint8Array(flashSize);
    this.ram = new Uint8Array(ramSize);
    this.fv = new DataView(this.flash.buffer);
    this.rv = new DataView(this.ram.buffer);
    this.cycles = 0;
    this.limit = 5e7; // instrucciones por llamada antes de darla por colgada
    this.minSp = 0xffffffff;
    for (const s of elf.segments) {
      if (s.addr >= RAM) this.ram.set(s.data, s.addr - RAM);
      else this.flash.set(s.data, s.addr);
    }
  }
  view(a, size, write) {
    a >>>= 0;
    if (a % size) this.fault(`acceso desalineado a ${a.toString(16)}`);
    if (a >= RAM && a + size <= RAM + this.ram.length) return [this.rv, a - RAM];
    if (!write && a + size <= this.flash.length) return [this.fv, a];
    this.fault(`acceso ${write ? "de escritura " : ""}invalido a ${a.toString(16)}`);
  }
  fault(m) { throw new Error(`HardFault: ${m} (pc=${(this.pc >>> 0).toString(16)})`); }
  ld(a, size, signed) {
    const [d, o] = this.view(a, size, false);
    if (size === 4) return d.getInt32(o, true);
    if (size === 2) return signed ? d.getInt16(o, true) : d.getUint16(o, true);
    return signed ? d.getInt8(o) : d.getUint8(o);
  }
  st(a, size, x) {
    const [d, o] = this.view(a, size, true);
    if (size === 4) d.setInt32(o, x, true); else if (size === 2) d.setUint16(o, x & 0xffff, true); else d.setUint8(o, x & 0xff);
  }
  bytes(a, n) { return this.ram.subarray((a >>> 0) - RAM, (a >>> 0) - RAM + n); }
  nz(x) { this.n = x < 0 ? 1 : 0; this.z = x === 0 ? 1 : 0; return x; }
  add(a, b, c) {
    const u = (a >>> 0) + (b >>> 0) + c, s = a + b + c, x = u | 0;
    this.c = u > 0xffffffff ? 1 : 0; this.v = s !== x ? 1 : 0;
    return this.nz(x);
  }
  call(name, ...args) {
    const f = this.sym[name];
    if (f === undefined) throw new Error("falta el simbolo " + name);
    args.forEach((a, i) => (this.r[i] = a));
    this.r[13] = RAM + this.ram.length;
    this.r[14] = STOP | 1;
    this.pc = f & ~1;
    const limit = this.cycles + this.limit;
    while (this.pc >>> 0 !== STOP) {
      this.step();
      if (this.cycles > limit) this.fault("bucle sin fin");
    }
    return this.r[0] >>> 0;
  }
  branch(a) {
    if (!(a & 1)) this.fault("salto a modo ARM");
    this.pc = a & ~1;
  }
  cond(k) {
    const { n, z, c, v } = this;
    const t = [z, c, n, v, c && !z, n === v, !z && n === v][k >> 1];
    return k & 1 ? !t : !!t;
  }
  step() {
    const r = this.r, pc = this.pc, op = this.fv.getUint16(pc, true);
    this.cycles++;
    this.pc = pc + 2;
    const d = op & 7, m = (op >> 3) & 7, o3 = (op >> 6) & 7, d8 = (op >> 8) & 7, i8 = op & 255, i5 = (op >> 6) & 31;
    switch (op >> 11) {
      case 0: if (i5) { this.c = (r[m] >>> (32 - i5)) & 1; r[d] = this.nz(r[m] << i5); } else r[d] = this.nz(r[m]); return;
      case 1: { const x = r[m]; this.c = i5 ? (x >>> (i5 - 1)) & 1 : x >>> 31; r[d] = this.nz(i5 ? (x >>> i5) | 0 : 0); return; }
      case 2: { const x = r[m]; this.c = i5 ? (x >> (i5 - 1)) & 1 : x >>> 31; r[d] = this.nz(x >> (i5 || 31)); return; }
      case 3: { const b = op & 0x400 ? o3 : r[o3]; r[d] = op & 0x200 ? this.add(r[m], ~b, 1) : this.add(r[m], b, 0); return; }
      case 4: r[d8] = this.nz(i8); return;
      case 5: this.add(r[d8], ~i8, 1); return;
      case 6: r[d8] = this.add(r[d8], i8, 0); return;
      case 7: r[d8] = this.add(r[d8], ~i8, 1); return;
      case 8:
        if (op & 0x400) {
          const rd = d | ((op >> 4) & 8), rm = (op >> 3) & 15, x = rm === 15 ? pc + 4 : r[rm];
          switch ((op >> 8) & 3) {
            case 0: { const y = ((rd === 15 ? pc + 4 : r[rd]) + x) | 0; if (rd === 15) this.pc = y & ~1; else r[rd] = y; return; }
            case 1: this.add(r[rd], ~x, 1); return;
            case 2: if (rd === 15) this.pc = x & ~1; else r[rd] = x; return;
            case 3: if (op & 0x80) r[14] = this.pc | 1; this.branch(x); return;
          }
        }
        return this.alu((op >> 6) & 15, d, m);
      case 9: r[d8] = this.ld(((pc + 4) & ~3) + i8 * 4, 4); return;
      case 10: case 11: {
        const a = (r[m] + r[o3]) | 0;
        switch ((op >> 9) & 7) {
          case 0: this.st(a, 4, r[d]); return; case 1: this.st(a, 2, r[d]); return; case 2: this.st(a, 1, r[d]); return;
          case 3: r[d] = this.ld(a, 1, true); return; case 4: r[d] = this.ld(a, 4); return; case 5: r[d] = this.ld(a, 2); return;
          case 6: r[d] = this.ld(a, 1); return; case 7: r[d] = this.ld(a, 2, true); return;
        }
      }
      case 12: this.st(r[m] + i5 * 4, 4, r[d]); return;
      case 13: r[d] = this.ld(r[m] + i5 * 4, 4); return;
      case 14: this.st(r[m] + i5, 1, r[d]); return;
      case 15: r[d] = this.ld(r[m] + i5, 1); return;
      case 16: this.st(r[m] + i5 * 2, 2, r[d]); return;
      case 17: r[d] = this.ld(r[m] + i5 * 2, 2); return;
      case 18: this.st(r[13] + i8 * 4, 4, r[d8]); return;
      case 19: r[d8] = this.ld(r[13] + i8 * 4, 4); return;
      case 20: r[d8] = ((pc + 4) & ~3) + i8 * 4; return;
      case 21: r[d8] = r[13] + i8 * 4; return;
      case 22: case 23: return this.misc(op, d, m, i8);
      case 24: case 25: {
        const load = op & 0x800; let a = r[d8]; const wb = !load || !(i8 & (1 << d8));
        for (let i = 0; i < 8; i++) if (i8 & (1 << i)) { if (load) r[i] = this.ld(a, 4); else this.st(a, 4, r[i]); a += 4; }
        if (wb) r[d8] = a;
        return;
      }
      case 26: case 27: {
        const k = (op >> 8) & 15;
        if (k === 15) { this.onSvc(i8, this); return; }
        if (k === 14) this.fault("UDF");
        if (this.cond(k)) this.pc = pc + 4 + ((i8 << 24) >> 23);
        return;
      }
      case 28: this.pc = pc + 4 + ((op << 21) >> 20); return;
      case 30: {
        const lo = this.fv.getUint16(pc + 2, true);
        this.pc = pc + 4;
        if ((lo & 0xd000) !== 0xd000) { if ((op & 0xfff0) === 0xf3b0) return; this.fault("instruccion de 32 bits desconocida"); }
        const s = (op >> 10) & 1, i1 = ~((lo >> 13) ^ s) & 1, i2 = ~((lo >> 11) ^ s) & 1;
        const off = ((s << 31) >> 7) | (i1 << 23) | (i2 << 22) | ((op & 0x3ff) << 12) | ((lo & 0x7ff) << 1);
        r[14] = this.pc | 1;
        this.pc = (pc + 4 + off) | 0;
        return;
      }
    }
    this.fault("instruccion desconocida " + op.toString(16));
  }
  alu(k, d, m) {
    const r = this.r, a = r[d], b = r[m], s = b & 255;
    switch (k) {
      case 0: r[d] = this.nz(a & b); return;
      case 1: r[d] = this.nz(a ^ b); return;
      case 2: if (s) this.c = s <= 32 ? (s === 32 ? a & 1 : (a >>> (32 - s)) & 1) : 0; r[d] = this.nz(s > 31 ? 0 : a << s); return;
      case 3: if (s) this.c = s <= 32 ? (a >>> (s - 1)) & 1 : 0; r[d] = this.nz(s > 31 ? 0 : (a >>> s) | 0); return;
      case 4: if (s) this.c = s < 32 ? (a >> (s - 1)) & 1 : a >>> 31; r[d] = this.nz(a >> Math.min(s, 31)); return;
      case 5: r[d] = this.add(a, b, this.c); return;
      case 6: r[d] = this.add(a, ~b, this.c); return;
      case 7: { const q = s & 31; const x = q ? (a >>> q) | (a << (32 - q)) : a; if (s) this.c = x >>> 31; r[d] = this.nz(x | 0); return; }
      case 8: this.nz(a & b); return;
      case 9: r[d] = this.add(~b, 0, 1); return;
      case 10: this.add(a, ~b, 1); return;
      case 11: this.add(a, b, 0); return;
      case 12: r[d] = this.nz(a | b); return;
      case 13: r[d] = this.nz(Math.imul(a, b)); return;
      case 14: r[d] = this.nz(a & ~b); return;
      case 15: r[d] = this.nz(~b); return;
    }
  }
  misc(op, d, m, i8) {
    const r = this.r;
    switch ((op >> 8) & 15) {
      case 0: r[13] += (op & 0x80 ? -1 : 1) * (op & 0x7f) * 4; if (r[13] >>> 0 < this.minSp) this.minSp = r[13] >>> 0; return;
      case 2: { const x = r[m]; r[d] = [(x << 16) >> 16, (x << 24) >> 24, x & 0xffff, x & 0xff][(op >> 6) & 3]; return; }
      case 4: case 5: {
        const regs = []; for (let i = 0; i < 8; i++) if (i8 & (1 << i)) regs.push(i);
        if (op & 0x100) regs.push(14);
        r[13] -= regs.length * 4; regs.forEach((x, i) => this.st(r[13] + i * 4, 4, r[x]));
        if (r[13] >>> 0 < this.minSp) this.minSp = r[13] >>> 0;
        return;
      }
      case 6: return; // cpsie/cpsid
      case 10: { const x = r[m]; const k = (op >> 6) & 3;
        if (k === 0) r[d] = ((x >>> 24) | ((x >>> 8) & 0xff00) | ((x << 8) & 0xff0000) | (x << 24)) | 0;
        else if (k === 1) r[d] = ((x >>> 8) & 0x00ff00ff) | ((x << 8) & 0xff00ff00);
        else r[d] = (((x & 0xff) << 24) >> 16) | ((x >>> 8) & 0xff);
        return; }
      case 12: case 13: {
        for (let i = 0; i < 8; i++) if (i8 & (1 << i)) { r[i] = this.ld(r[13], 4); r[13] += 4; }
        if (op & 0x100) { const a = this.ld(r[13], 4); r[13] += 4; this.branch(a); }
        return;
      }
      case 15: return; // nop y similares
    }
    this.fault("instruccion desconocida " + op.toString(16));
  }
}
