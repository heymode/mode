import { describe, expect, it } from "vitest";
import { labelFromArsc } from "../src/arsc.js";

/**
 * A small resources.arsc, built by hand: a global string pool, one package (0x7f) with one
 * type (0x0f, "string"), and one ResTable_type chunk per configuration.
 */
type Entry = { kind: "string"; index: number } | { kind: "ref"; id: number } | { kind: "compact-string"; index: number } | null;

interface Config {
  language?: string;
  region?: string;
  entries: Entry[];
  offsets?: "u32" | "u16" | "sparse";
}

function u16(n: number) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}
function chunk(type: number, header: Buffer, body: Buffer) {
  const headerSize = 8 + header.length;
  return Buffer.concat([u16(type), u16(headerSize), u32(headerSize + body.length), header, body]);
}

function stringPool(strings: string[], utf8: boolean) {
  const data: Buffer[] = [];
  const offsets: number[] = [];
  let at = 0;
  for (const s of strings) {
    let b: Buffer;
    if (utf8) {
      const bytes = Buffer.from(s, "utf8");
      const len16 = [...s].length; // fine for the BMP strings used here
      const enc = (n: number) => (n > 0x7f ? Buffer.from([0x80 | (n >> 8), n & 0xff]) : Buffer.from([n]));
      b = Buffer.concat([enc(len16), enc(bytes.length), bytes, Buffer.from([0])]);
    } else {
      const chars = Buffer.from(s, "utf16le");
      b = Buffer.concat([u16(chars.length / 2), chars, u16(0)]);
    }
    offsets.push(at);
    at += b.length;
    data.push(b);
  }
  let body = Buffer.concat(data);
  while (body.length % 4) body = Buffer.concat([body, Buffer.from([0])]);
  const offsetTable = Buffer.concat(offsets.map(u32));
  // header: stringCount, styleCount, flags, stringsStart, stylesStart
  const headerLen = 8 + 20;
  const header = Buffer.concat([u32(strings.length), u32(0), u32(utf8 ? 1 << 8 : 0), u32(headerLen + offsetTable.length), u32(0)]);
  return chunk(0x0001, header, Buffer.concat([offsetTable, body]));
}

function typeChunk(config: Config) {
  const cfg = Buffer.alloc(64);
  cfg.writeUInt32LE(64, 0);
  if (config.language) cfg.write(config.language, 8, "ascii");
  if (config.region) cfg.write(config.region, 10, "ascii");
  const entries: Buffer[] = [];
  const offsets: number[] = [];
  let at = 0;
  for (const e of config.entries) {
    if (!e) {
      offsets.push(-1);
      continue;
    }
    let b: Buffer;
    if (e.kind === "compact-string") {
      // key u16, flags u16 (FLAG_COMPACT | type << 8), data u32
      b = Buffer.concat([u16(0), u16(0x0008 | (0x03 << 8)), u32(e.index)]);
    } else {
      const value = Buffer.concat([u16(8), Buffer.from([0]), Buffer.from([e.kind === "string" ? 0x03 : 0x01]), u32(e.kind === "string" ? e.index : e.id)]);
      b = Buffer.concat([u16(8), u16(0), u32(0), value]);
    }
    offsets.push(at);
    at += b.length;
    entries.push(b);
  }
  const mode = config.offsets ?? "u32";
  let table: Buffer;
  let flags = 0;
  let count = config.entries.length;
  if (mode === "u16") {
    flags = 0x02;
    table = Buffer.concat(offsets.map((o) => u16(o < 0 ? 0xffff : o / 4)));
  } else if (mode === "sparse") {
    flags = 0x01;
    const present = offsets.map((o, i) => [i, o]).filter(([, o]) => o >= 0);
    count = present.length;
    table = Buffer.concat(present.map(([i, o]) => Buffer.concat([u16(i), u16(o / 4)])));
  } else {
    table = Buffer.concat(offsets.map((o) => u32(o < 0 ? 0xffffffff : o)));
  }
  while (table.length % 4) table = Buffer.concat([table, Buffer.from([0])]);
  const headerFixed = 8 + 12 + 64; // chunk header + id/flags/reserved/entryCount/entriesStart + config
  const header = Buffer.concat([Buffer.from([0x0f, flags]), u16(0), u32(count), u32(headerFixed + table.length), cfg]);
  return chunk(0x0201, header, Buffer.concat([table, ...entries]));
}

function arsc(strings: string[], configs: Config[], utf8 = true) {
  const name = Buffer.alloc(256);
  name.write("com.example", 0, "utf16le");
  const types = stringPool(["string"], true);
  const keys = stringPool(["app_name", "alias", "other"], true);
  const pkgHeader = Buffer.concat([u32(0x7f), name, u32(0), u32(0), u32(0), u32(0), u32(0)]);
  const pkg = chunk(0x0200, pkgHeader, Buffer.concat([types, keys, ...configs.map(typeChunk)]));
  return chunk(0x0002, u32(1), Buffer.concat([stringPool(strings, utf8), pkg]));
}

const strings = ["Mon App", "My App", "Weather", "Wetter"];

describe("labelFromArsc", () => {
  it("prefers the default configuration over other languages", () => {
    const table = arsc(strings, [
      { language: "fr", entries: [{ kind: "string", index: 0 }] },
      { entries: [{ kind: "string", index: 1 }] },
    ]);
    expect(labelFromArsc(table, 0x7f0f0000)).toBe("My App");
  });

  it("falls back to English, then any language", () => {
    const en = arsc(strings, [
      { language: "de", entries: [{ kind: "string", index: 3 }] },
      { language: "en", region: "GB", entries: [{ kind: "string", index: 2 }] },
    ]);
    expect(labelFromArsc(en, 0x7f0f0000)).toBe("Weather");
    const de = arsc(strings, [{ language: "de", entries: [{ kind: "string", index: 3 }] }]);
    expect(labelFromArsc(de, 0x7f0f0000)).toBe("Wetter");
  });

  it("follows a reference to another string", () => {
    const table = arsc(strings, [{ entries: [{ kind: "ref", id: 0x7f0f0002 }, null, { kind: "string", index: 2 }] }]);
    expect(labelFromArsc(table, 0x7f0f0000)).toBe("Weather");
  });

  it("reads UTF-16 string pools", () => {
    const table = arsc(["Réglages", "Ajustes"], [{ entries: [{ kind: "string", index: 0 }] }], false);
    expect(labelFromArsc(table, 0x7f0f0000)).toBe("Réglages");
  });

  it("reads 16-bit offsets, sparse tables and compact entries", () => {
    const u16 = arsc(strings, [{ offsets: "u16", entries: [null, { kind: "string", index: 2 }] }]);
    expect(labelFromArsc(u16, 0x7f0f0001)).toBe("Weather");
    expect(labelFromArsc(u16, 0x7f0f0000)).toBeNull();
    const sparse = arsc(strings, [{ offsets: "sparse", entries: [null, null, { kind: "string", index: 1 }] }]);
    expect(labelFromArsc(sparse, 0x7f0f0002)).toBe("My App");
    expect(labelFromArsc(sparse, 0x7f0f0001)).toBeNull();
    const compact = arsc(strings, [{ entries: [{ kind: "compact-string", index: 2 }] }]);
    expect(labelFromArsc(compact, 0x7f0f0000)).toBe("Weather");
  });

  it("answers null for missing ids and garbage instead of throwing", () => {
    const table = arsc(strings, [{ entries: [{ kind: "string", index: 0 }] }]);
    expect(labelFromArsc(table, 0x7f0f0009)).toBeNull();
    expect(labelFromArsc(table, 0x7f100000)).toBeNull();
    expect(labelFromArsc(Buffer.from("not a table at all"), 0x7f0f0000)).toBeNull();
    expect(labelFromArsc(Buffer.alloc(0), 0x7f0f0000)).toBeNull();
  });
});
