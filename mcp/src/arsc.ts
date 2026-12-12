/**
 * Reads one string resource from an APK's compiled resource table (resources.arsc).
 *
 * Android's package manager tells adb an app's label only as a resource id
 * (`labelRes=0x7f140b98`). To show "Play Store" instead of com.android.vending, we stream
 * resources.arsc out of the APK (`unzip -p` on the phone) and look the id up here. Only what
 * a label needs: the global string pool, a package's type chunks, plain and sparse and
 * 16-bit-offset entry tables, compact entries (Android 14+), and string or reference values.
 *
 * Format: frameworks/base/libs/androidfw/include/androidfw/ResourceTypes.h.
 */

const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_TABLE_PACKAGE_TYPE = 0x0200;
const RES_TABLE_TYPE_TYPE = 0x0201;

const UTF8_FLAG = 1 << 8;
const FLAG_SPARSE = 0x01;
const FLAG_OFFSET16 = 0x02;

const ENTRY_FLAG_COMPLEX = 0x0001;
const ENTRY_FLAG_COMPACT = 0x0008;

const TYPE_REFERENCE = 0x01;
const TYPE_STRING = 0x03;

const NO_ENTRY32 = 0xffffffff;
const NO_ENTRY16 = 0xffff;

interface Value {
  type: number;
  data: number;
}

interface Candidate {
  /** Two letters, or "" for the default configuration. */
  language: string;
  /** Any other qualifier is set (a region, a screen size, night mode...). */
  qualified: boolean;
  value: Value;
}

export class ResourceTable {
  private readonly buf: Uint8Array;
  private readonly view: DataView;
  private readonly strings: StringPool;
  /** package id -> type chunks' offsets, by type id. */
  private readonly types = new Map<number, Map<number, number[]>>();

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (this.u16(0) !== RES_TABLE_TYPE) throw new Error("not a resource table");
    let pool: StringPool | null = null;
    let off = this.u16(2);
    const end = Math.min(this.u32(4), buf.byteLength);
    while (off + 8 <= end) {
      const type = this.u16(off);
      const size = this.u32(off + 4);
      if (size < 8) break;
      if (type === RES_STRING_POOL_TYPE && !pool) pool = new StringPool(this.view, buf, off);
      else if (type === RES_TABLE_PACKAGE_TYPE) this.indexPackage(off, size);
      off += size;
    }
    if (!pool) throw new Error("resource table has no string pool");
    this.strings = pool;
  }

  /** The string for [resId] in the default language (else English, else any), following references. */
  string(resId: number, depth = 0): string | null {
    const value = this.pick(this.values(resId));
    if (!value) return null;
    if (value.type === TYPE_STRING) return this.strings.get(value.data);
    if (value.type === TYPE_REFERENCE && depth < 4 && value.data !== 0) return this.string(value.data, depth + 1);
    return null;
  }

  private pick(candidates: Candidate[]): Value | null {
    const rank = (c: Candidate) => (c.language === "" ? (c.qualified ? 1 : 0) : c.language === "en" ? (c.qualified ? 3 : 2) : 4);
    const best = [...candidates].sort((a, b) => rank(a) - rank(b))[0];
    return best?.value ?? null;
  }

  private indexPackage(start: number, size: number) {
    const id = this.u32(start + 8);
    const headerSize = this.u16(start + 2);
    const byType = new Map<number, number[]>();
    let off = start + headerSize;
    const end = start + size;
    while (off + 8 <= end) {
      const type = this.u16(off);
      const chunkSize = this.u32(off + 4);
      if (chunkSize < 8) break;
      if (type === RES_TABLE_TYPE_TYPE) {
        const typeId = this.view.getUint8(off + 8);
        const list = byType.get(typeId) ?? [];
        list.push(off);
        byType.set(typeId, list);
      }
      off += chunkSize;
    }
    this.types.set(id, byType);
  }

  private values(resId: number): Candidate[] {
    const pkg = (resId >>> 24) & 0xff;
    const typeId = (resId >>> 16) & 0xff;
    const entry = resId & 0xffff;
    const chunks = this.types.get(pkg)?.get(typeId) ?? [];
    const out: Candidate[] = [];
    for (const chunk of chunks) {
      const value = this.entryValue(chunk, entry);
      if (value) out.push({ ...this.config(chunk), value });
    }
    return out;
  }

  /** ResTable_type: header(8) id(1) flags(1) reserved(2) entryCount(4) entriesStart(4) config(...). */
  private entryValue(chunk: number, index: number): Value | null {
    const headerSize = this.u16(chunk + 2);
    const flags = this.view.getUint8(chunk + 9);
    const entryCount = this.u32(chunk + 12);
    const entriesStart = this.u32(chunk + 16);
    const offsets = chunk + headerSize;
    let entryOffset: number | null = null;
    if (flags & FLAG_SPARSE) {
      // Sorted { u16 index; u16 offset / 4 } pairs.
      let lo = 0;
      let hi = entryCount - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const at = offsets + mid * 4;
        const idx = this.u16(at);
        if (idx === index) {
          entryOffset = this.u16(at + 2) * 4;
          break;
        }
        if (idx < index) lo = mid + 1;
        else hi = mid - 1;
      }
    } else {
      if (index >= entryCount) return null;
      if (flags & FLAG_OFFSET16) {
        const o = this.u16(offsets + index * 2);
        if (o !== NO_ENTRY16) entryOffset = o * 4;
      } else {
        const o = this.u32(offsets + index * 4);
        if (o !== NO_ENTRY32) entryOffset = o;
      }
    }
    if (entryOffset === null) return null;
    const e = chunk + entriesStart + entryOffset;
    if (e + 8 > this.buf.byteLength) return null;
    const entryFlags = this.u16(e + 2);
    if (entryFlags & ENTRY_FLAG_COMPACT) {
      // { u16 key; u16 flags (type in the high byte); u32 data }
      return { type: entryFlags >>> 8, data: this.u32(e + 4) };
    }
    if (entryFlags & ENTRY_FLAG_COMPLEX) return null; // a bag (style, plural), never a label
    const size = this.u16(e);
    const v = e + size; // Res_value: size(2) res0(1) dataType(1) data(4)
    if (v + 8 > this.buf.byteLength) return null;
    return { type: this.view.getUint8(v + 3), data: this.u32(v + 4) };
  }

  /** ResTable_config starts at +20: size(4) mcc(2) mnc(2) language(2) country(2) ... */
  private config(chunk: number): { language: string; qualified: boolean } {
    const c = chunk + 20;
    const size = this.u32(c);
    const lang = [this.view.getUint8(c + 8), this.view.getUint8(c + 9)];
    // Packed three-letter languages set the high bit; treat them as "some other language".
    const language = lang[0] === 0 ? "" : lang[0] & 0x80 ? "??" : String.fromCharCode(lang[0], lang[1]);
    let qualified = false;
    for (let i = 4; i < Math.min(size, 64); i++) {
      if (i === 8 || i === 9) continue;
      if (this.view.getUint8(c + i) !== 0) {
        qualified = true;
        break;
      }
    }
    return { language, qualified };
  }

  private u16(off: number): number {
    return this.view.getUint16(off, true);
  }

  private u32(off: number): number {
    return this.view.getUint32(off, true);
  }
}

class StringPool {
  private readonly view: DataView;
  private readonly buf: Uint8Array;
  private readonly count: number;
  private readonly utf8: boolean;
  private readonly offsets: number;
  private readonly stringsStart: number;
  private readonly cache = new Map<number, string>();

  constructor(view: DataView, buf: Uint8Array, start: number) {
    this.view = view;
    this.buf = buf;
    const headerSize = view.getUint16(start + 2, true);
    this.count = view.getUint32(start + 8, true);
    const flags = view.getUint32(start + 16, true);
    this.utf8 = (flags & UTF8_FLAG) !== 0;
    this.stringsStart = start + view.getUint32(start + 20, true);
    this.offsets = start + headerSize;
  }

  get(index: number): string | null {
    if (index < 0 || index >= this.count) return null;
    const hit = this.cache.get(index);
    if (hit !== undefined) return hit;
    let at = this.stringsStart + this.view.getUint32(this.offsets + index * 4, true);
    let s: string;
    if (this.utf8) {
      // UTF-16 length, then UTF-8 length (each 1 or 2 bytes), then the bytes.
      at += this.view.getUint8(at) & 0x80 ? 2 : 1;
      let len = this.view.getUint8(at);
      if (len & 0x80) {
        len = ((len & 0x7f) << 8) | this.view.getUint8(at + 1);
        at += 2;
      } else at += 1;
      s = new TextDecoder("utf-8").decode(this.buf.subarray(at, at + len));
    } else {
      let len = this.view.getUint16(at, true);
      if (len & 0x8000) {
        len = ((len & 0x7fff) << 16) | this.view.getUint16(at + 2, true);
        at += 4;
      } else at += 2;
      s = new TextDecoder("utf-16le").decode(this.buf.subarray(at, at + len * 2));
    }
    this.cache.set(index, s);
    return s;
  }
}

/** The label for [resId] in [arsc], or null when it can't be read. Never throws. */
export function labelFromArsc(arsc: Uint8Array, resId: number): string | null {
  try {
    const label = new ResourceTable(arsc).string(resId);
    return label && label.trim() ? label.trim() : null;
  } catch {
    return null;
  }
}
