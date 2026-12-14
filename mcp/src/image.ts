/**
 * Screenshots, made small. A phone's screen is ~1080×2400 or more; an image that size costs a
 * model thousands of tokens and adds nothing for finding a button. We shrink it with a box
 * filter (each new pixel is the average of the pixels it covers, so text stays readable) and
 * re-encode it as an RGB PNG.
 */
import { PNG } from "pngjs";

export interface Shrunk {
  png: Buffer;
  width: number;
  height: number;
  /** The original's size. */
  sourceWidth: number;
  sourceHeight: number;
  /** Nearly every pixel is black: the screen is off, or the app blocks screenshots. */
  blank: boolean;
}

/** The scale that fits [longSide] into [maxSide] (never enlarges). */
export function scaleFor(longSide: number, maxSide: number): number {
  if (longSide <= 0) return 1;
  return Math.min(1, maxSide / longSide);
}

export function shrinkPng(input: Buffer, scale: number): Shrunk {
  const src = PNG.sync.read(input);
  const sw = src.width;
  const sh = src.height;
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const out = new PNG({ width: w, height: h });
  const s = src.data;
  const d = out.data; // pngjs keeps RGBA in memory; colorType 2 drops alpha on write
  const fx = sw / w;
  const fy = sh / h;
  let lit = 0;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * fy);
    const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((y + 1) * fy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * fx);
      const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((x + 1) * fx)));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * sw + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          r += s[i];
          g += s[i + 1];
          b += s[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * w + x) * 4;
      d[o] = r / n;
      d[o + 1] = g / n;
      d[o + 2] = b / n;
      d[o + 3] = 255;
      if (d[o] > 16 || d[o + 1] > 16 || d[o + 2] > 16) lit++;
    }
  }
  const png = PNG.sync.write(out, { colorType: 2, inputHasAlpha: true, deflateLevel: 6 });
  return { png, width: w, height: h, sourceWidth: sw, sourceHeight: sh, blank: lit < w * h * 0.002 };
}
