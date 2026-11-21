import { APP_BACKGROUND, BEAD_H, BEAD_RADIUS, BEAD_W, CELL_H, CELL_W, GAP, LIGHT_OUTLINE } from './beadGeometry';
import { luminance, type Pattern, type Rgb } from './pattern';

/**
 * The Share Image (ADR-0009): a square crop of the middle of a pattern, drawn like a Gallery tile.
 * Workers have no canvas, so beads are rasterised here and written as an indexed-colour PNG.
 */
export const SHARE_IMAGE_PX = 600;
// Below this bead size in pixels, rounded corners and gaps are invisible, so beads are drawn as plain cells.
export const MIN_DETAILED_BEAD_PX = 4;
const OUTLINE_WIDTH = 0.6;

/** The part of the bead grid shown, in beads from the top-left. */
export interface ShareCrop {
  x: number;
  y: number;
  columns: number;
  rows: number;
}

export interface ShareRaster {
  size: number;
  /** Colour of every palette index used in `pixels`. */
  colours: Rgb[];
  /** One palette index per pixel, row-major. */
  pixels: Uint8Array;
}

// Palette indices of the raster: the bead colours follow these two.
const BACKGROUND_INDEX = 0;
const OUTLINE_INDEX = 1;
const FIRST_BEAD_INDEX = 2;

/** The middle square: full width and middle rows for a tall pattern, full height and middle columns for a wide one. */
export function shareCrop(width: number, height: number): ShareCrop {
  const contentW = width * CELL_W;
  const contentH = height * CELL_H;
  if (contentH >= contentW) {
    const rows = Math.min(height, Math.max(1, Math.round(contentW / CELL_H)));
    return { x: 0, y: Math.floor((height - rows) / 2), columns: width, rows };
  }
  const columns = Math.min(width, Math.max(1, Math.round(contentH / CELL_W)));
  return { x: Math.floor((width - columns) / 2), y: 0, columns, rows: height };
}

// What each pixel of a cell shows; every cell has the same whole-pixel size, so one mask serves them all.
const MASK_GAP = 0;
const MASK_FILL = 1;
const MASK_EDGE = 2;

/** Distance inside the bead's nearer edge along one axis, in world units; negative in the gap between beads. */
function inset(pixel: number, cellPx: number, cellSize: number, beadSize: number): number {
  const along = ((pixel + 0.5) / cellPx) * cellSize - GAP / 2;
  return Math.min(along, beadSize - along);
}

function cellMask(cellW: number, cellH: number, scale: number): Uint8Array {
  const mask = new Uint8Array(cellW * cellH);
  if (BEAD_W * scale < MIN_DETAILED_BEAD_PX) return mask.fill(MASK_FILL);
  // At least one pixel wide, as the canvas would antialias a thinner stroke into a visible line.
  const outline = Math.max(OUTLINE_WIDTH, 1 / scale);
  const r = BEAD_RADIUS;
  for (let v = 0; v < cellH; v++) {
    const dy = inset(v, cellH, CELL_H, BEAD_H);
    for (let u = 0; u < cellW; u++) {
      const dx = inset(u, cellW, CELL_W, BEAD_W);
      if (dx < 0 || dy < 0) continue;
      let edge = Math.min(dx, dy);
      if (dx < r && dy < r) {
        // A rounded corner: inside if within the radius of the corner circle's centre.
        const distance = Math.hypot(r - dx, r - dy);
        if (distance > r) continue;
        edge = r - distance;
      }
      mask[v * cellW + u] = edge < outline ? MASK_EDGE : MASK_FILL;
    }
  }
  return mask;
}

export function shareImageRaster(pattern: Pattern): ShareRaster {
  const crop = shareCrop(pattern.width, pattern.height);
  const size = SHARE_IMAGE_PX;
  const scale = size / Math.max(crop.columns * CELL_W, crop.rows * CELL_H);
  const cellW = Math.max(1, Math.floor(CELL_W * scale));
  const cellH = Math.max(1, Math.floor(CELL_H * scale));
  const mask = cellMask(cellW, cellH, scale);
  const left = Math.floor((size - crop.columns * cellW) / 2);
  const top = Math.floor((size - crop.rows * cellH) / 2);

  const light = pattern.palette.map((c) => luminance(c.rgb) > 0.85);
  const pixels = new Uint8Array(size * size).fill(BACKGROUND_INDEX);
  for (let cy = 0; cy < crop.rows; cy++) {
    const rowStart = (crop.y + cy) * pattern.width + crop.x;
    for (let v = 0; v < cellH; v++) {
      const maskRow = v * cellW;
      let p = (top + cy * cellH + v) * size + left;
      for (let cx = 0; cx < crop.columns; cx++) {
        const colour = pattern.beads[rowStart + cx];
        const fill = FIRST_BEAD_INDEX + colour;
        const edge = light[colour] ? OUTLINE_INDEX : fill;
        for (let u = 0; u < cellW; u++, p++) {
          const m = mask[maskRow + u];
          if (m !== MASK_GAP) pixels[p] = m === MASK_EDGE ? edge : fill;
        }
      }
    }
  }

  return {
    size,
    colours: [hexToRgb(APP_BACKGROUND), hexToRgb(LIGHT_OUTLINE), ...pattern.palette.map((c) => c.rgb)],
    pixels,
  };
}

/** The Share Image as PNG bytes. */
export async function shareImagePng(pattern: Pattern): Promise<Uint8Array> {
  return encodeIndexedPng(shareImageRaster(pattern));
}

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return { r: n >> 16, g: (n >> 8) & 0xff, b: n & 0xff };
}

// PNG writer for 8-bit indexed images: just the chunks a browser and a messaging app need.

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

async function encodeIndexedPng({ size, colours, pixels }: ShareRaster): Promise<Uint8Array> {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header[8] = 8; // bit depth
  header[9] = 3; // colour type: indexed

  const palette = new Uint8Array(colours.length * 3);
  colours.forEach(({ r, g, b }, i) => palette.set([r, g, b], i * 3));

  // Each scanline starts with its filter type. "Up" stores the difference from the row above, so the many
  // repeated rows inside a bead become zeros, which compress fastest.
  const scanlines = new Uint8Array(size * (size + 1));
  for (let y = 0; y < size; y++) {
    const out = y * (size + 1);
    scanlines[out] = y === 0 ? 0 : 2;
    for (let x = 0, i = y * size; x < size; x++, i++) {
      scanlines[out + 1 + x] = y === 0 ? pixels[i] : (pixels[i] - pixels[i - size]) & 0xff;
    }
  }
  // PNG wants zlib framing, which CompressionStream calls 'deflate'.
  const compressed = await compress(scanlines);

  const chunks = [chunk('IHDR', header), chunk('PLTE', palette), chunk('IDAT', compressed), chunk('IEND', new Uint8Array())];
  const png = new Uint8Array(PNG_SIGNATURE.length + chunks.reduce((n, c) => n + c.length, 0));
  png.set(PNG_SIGNATURE);
  let offset = PNG_SIGNATURE.length;
  for (const c of chunks) {
    png.set(c, offset);
    offset += c.length;
  }
  return png;
}

async function compress(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

let crcTable: Uint32Array | null = null;

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
