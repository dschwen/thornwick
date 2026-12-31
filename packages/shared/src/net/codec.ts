/**
 * Compact binary encoding for network messages (DESIGN.md §7.3): a MessagePack
 * subset plus one extension — numbers that are exact multiples of 0.01 (our
 * quantised positions) travel as 1–5 byte integers instead of 9-byte doubles.
 * Wire-compatible with MessagePack except for ext type 1 ("centi").
 */

const EXT_CENTI = 1;
const enc = new TextEncoder();
const dec = new TextDecoder();

class Writer {
  buf = new Uint8Array(1024);
  view = new DataView(this.buf.buffer);
  pos = 0;

  ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const nb = new Uint8Array(size);
    nb.set(this.buf);
    this.buf = nb;
    this.view = new DataView(nb.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v;
  }

  u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, v);
    this.pos += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, v);
    this.pos += 4;
  }

  i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.pos, v);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, v);
    this.pos += 8;
  }

  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }
}

function writeInt(w: Writer, v: number): void {
  if (v >= 0) {
    if (v < 128) w.u8(v);
    else if (v < 256) {
      w.u8(0xcc);
      w.u8(v);
    } else if (v < 65536) {
      w.u8(0xcd);
      w.u16(v);
    } else if (v < 4294967296) {
      w.u8(0xce);
      w.u32(v);
    } else {
      w.u8(0xcb);
      w.f64(v);
    }
  } else if (v >= -32) w.u8(v & 0xff);
  else if (v >= -128) {
    w.u8(0xd0);
    w.u8(v & 0xff);
  } else if (v >= -32768) {
    w.u8(0xd1);
    w.u16(v & 0xffff);
  } else if (v >= -2147483648) {
    w.u8(0xd2);
    w.i32(v);
  } else {
    w.u8(0xcb);
    w.f64(v);
  }
}

function writeValue(w: Writer, v: unknown): void {
  if (v === null || v === undefined) w.u8(0xc0);
  else if (v === false) w.u8(0xc2);
  else if (v === true) w.u8(0xc3);
  else if (typeof v === 'number') {
    if (Number.isInteger(v)) writeInt(w, v);
    else {
      const c = Math.round(v * 100);
      if (Math.abs(c / 100 - v) < 1e-9 && Math.abs(c) < 2147483648) {
        // fixext 4 with int32 payload
        w.u8(0xd6);
        w.u8(EXT_CENTI);
        w.i32(c);
      } else {
        w.u8(0xcb);
        w.f64(v);
      }
    }
  } else if (typeof v === 'string') {
    const b = enc.encode(v);
    if (b.length < 32) w.u8(0xa0 | b.length);
    else if (b.length < 256) {
      w.u8(0xd9);
      w.u8(b.length);
    } else if (b.length < 65536) {
      w.u8(0xda);
      w.u16(b.length);
    } else {
      w.u8(0xdb);
      w.u32(b.length);
    }
    w.bytes(b);
  } else if (Array.isArray(v)) {
    if (v.length < 16) w.u8(0x90 | v.length);
    else if (v.length < 65536) {
      w.u8(0xdc);
      w.u16(v.length);
    } else {
      w.u8(0xdd);
      w.u32(v.length);
    }
    for (const x of v) writeValue(w, x);
  } else if (typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    if (entries.length < 16) w.u8(0x80 | entries.length);
    else if (entries.length < 65536) {
      w.u8(0xde);
      w.u16(entries.length);
    } else {
      w.u8(0xdf);
      w.u32(entries.length);
    }
    for (const [k, x] of entries) {
      writeValue(w, k);
      writeValue(w, x);
    }
  } else throw new Error(`codec: cannot encode ${typeof v}`);
}

export function encode(v: unknown): Uint8Array {
  const w = new Writer();
  writeValue(w, v);
  return w.buf.slice(0, w.pos);
}

class Reader {
  pos = 0;
  readonly view: DataView;

  constructor(readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  u8(): number {
    if (this.pos >= this.buf.length) throw new Error('codec: truncated');
    return this.buf[this.pos++]!;
  }

  take(n: number): number {
    const p = this.pos;
    if (p + n > this.buf.length) throw new Error('codec: truncated');
    this.pos += n;
    return p;
  }
}

function str(r: Reader, n: number): string {
  const p = r.take(n);
  return dec.decode(r.buf.subarray(p, p + n));
}

function arr(r: Reader, n: number, depth: number): unknown[] {
  if (n > r.buf.length) throw new Error('codec: bad length');
  const out = new Array<unknown>(n);
  for (let i = 0; i < n; i++) out[i] = readValue(r, depth + 1);
  return out;
}

function map(r: Reader, n: number, depth: number): Record<string, unknown> {
  if (n > r.buf.length) throw new Error('codec: bad length');
  const out: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    const k = readValue(r, depth + 1);
    if (typeof k !== 'string' || k === '__proto__') throw new Error('codec: bad key');
    out[k] = readValue(r, depth + 1);
  }
  return out;
}

function readValue(r: Reader, depth: number): unknown {
  if (depth > 32) throw new Error('codec: too deep');
  const b = r.u8();
  if (b < 0x80) return b;
  if (b >= 0xe0) return b - 0x100;
  if ((b & 0xf0) === 0x80) return map(r, b & 0x0f, depth);
  if ((b & 0xf0) === 0x90) return arr(r, b & 0x0f, depth);
  if ((b & 0xe0) === 0xa0) return str(r, b & 0x1f);
  const v = r.view;
  switch (b) {
    case 0xc0:
      return null;
    case 0xc2:
      return false;
    case 0xc3:
      return true;
    case 0xcc:
      return v.getUint8(r.take(1));
    case 0xcd:
      return v.getUint16(r.take(2));
    case 0xce:
      return v.getUint32(r.take(4));
    case 0xd0:
      return v.getInt8(r.take(1));
    case 0xd1:
      return v.getInt16(r.take(2));
    case 0xd2:
      return v.getInt32(r.take(4));
    case 0xcb:
      return v.getFloat64(r.take(8));
    case 0xca:
      return v.getFloat32(r.take(4));
    case 0xd6: {
      const type = v.getInt8(r.take(1));
      const payload = v.getInt32(r.take(4));
      if (type !== EXT_CENTI) throw new Error(`codec: unknown ext ${type}`);
      return payload / 100;
    }
    case 0xd9:
      return str(r, v.getUint8(r.take(1)));
    case 0xda:
      return str(r, v.getUint16(r.take(2)));
    case 0xdb:
      return str(r, v.getUint32(r.take(4)));
    case 0xdc:
      return arr(r, v.getUint16(r.take(2)), depth);
    case 0xdd:
      return arr(r, v.getUint32(r.take(4)), depth);
    case 0xde:
      return map(r, v.getUint16(r.take(2)), depth);
    case 0xdf:
      return map(r, v.getUint32(r.take(4)), depth);
    default:
      throw new Error(`codec: unsupported byte 0x${b.toString(16)}`);
  }
}

export function decode(buf: Uint8Array): unknown {
  const r = new Reader(buf);
  const v = readValue(r, 0);
  if (r.pos !== buf.length) throw new Error('codec: trailing bytes');
  return v;
}
