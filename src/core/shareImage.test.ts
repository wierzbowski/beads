import { describe, expect, it } from 'vitest';
import { CELL_H, CELL_W } from './beadGeometry';
import { decodePattern, encodePattern } from './codec';
import { MAX_COLOURS, MAX_HEIGHT, MAX_WIDTH, type Pattern } from './pattern';
import { SHARE_IMAGE_PX, shareCrop, shareImagePng, shareImageRaster } from './shareImage';
import { patternFromRows } from './testPatterns';

describe('shareCrop', () => {
  it('keeps the full width and the middle rows of a tall pattern', () => {
    expect(shareCrop(17, 67)).toEqual({ x: 0, y: 26, columns: 17, rows: 14 });
  });

  it('keeps the full height and the middle columns of a wide pattern', () => {
    expect(shareCrop(67, 17)).toEqual({ x: 23, y: 0, columns: 20, rows: 17 });
  });

  it('shows a nearly square pattern whole', () => {
    expect(shareCrop(3, 3)).toEqual({ x: 0, y: 0, columns: 3, rows: 3 });
  });
});

describe('shareImageRaster', () => {
  // Top row red and white, bottom row green and blue.
  const pattern = patternFromRows(['RW', 'GB']);
  const raster = shareImageRaster(pattern);
  const scale = SHARE_IMAGE_PX / Math.max(2 * CELL_W, 2 * CELL_H);
  const cellW = Math.floor(CELL_W * scale);
  const cellH = Math.floor(CELL_H * scale);
  const left = Math.floor((SHARE_IMAGE_PX - 2 * cellW) / 2);
  const top = Math.floor((SHARE_IMAGE_PX - 2 * cellH) / 2);
  /** The raster's colour at a point given in world units. */
  const at = (x: number, y: number) => {
    const px = left + Math.floor((x / CELL_W) * cellW);
    const py = top + Math.floor((y / CELL_H) * cellH);
    return raster.colours[raster.pixels[py * raster.size + px]];
  };

  it('is a square of the Share Image size', () => {
    expect(raster.size).toBe(SHARE_IMAGE_PX);
    expect(raster.pixels.length).toBe(SHARE_IMAGE_PX * SHARE_IMAGE_PX);
  });

  it('fills each bead with its colour', () => {
    expect(at(CELL_W / 2, CELL_H / 2)).toEqual({ r: 255, g: 0, b: 0 });
    expect(at(CELL_W * 1.5, CELL_H * 1.5)).toEqual({ r: 0, g: 0, b: 255 });
  });

  it('leaves the gap between beads and the corners as background', () => {
    const background = { r: 0xf4, g: 0xf3, b: 0xf1 };
    expect(at(CELL_W, CELL_H / 2)).toEqual(background);
    expect(at(0.9, 0.9)).toEqual(background);
  });

  it('outlines light beads only', () => {
    const outline = { r: 0xa8, g: 0xa3, b: 0x9a };
    expect(at(CELL_W * 1.5, CELL_H / 2)).toEqual({ r: 255, g: 255, b: 255 });
    expect(at(CELL_W + 1.1, CELL_H / 2)).toEqual(outline);
    expect(at(1.1, CELL_H / 2)).toEqual({ r: 255, g: 0, b: 0 });
  });
});

describe('shareImagePng', () => {
  it('writes a valid indexed PNG of the raster', async () => {
    const png = await shareImagePng(patternFromRows(['RG', 'BW']));
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(String.fromCharCode(...png.subarray(12, 16))).toBe('IHDR');
    expect(view.getUint32(16)).toBe(SHARE_IMAGE_PX);
    expect(view.getUint32(20)).toBe(SHARE_IMAGE_PX);
    expect(png[25]).toBe(3);
  });

  it('draws the largest pattern quickly enough for the Worker (ADR-0009)', async () => {
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const largest: Pattern = {
      name: 'Największy',
      width: MAX_WIDTH,
      height: MAX_HEIGHT,
      palette: Array.from({ length: MAX_COLOURS }, (_, i) => ({ rgb: { r: i * 8, g: 255 - i * 8, b: 128 }, label: `${i}` })),
      beads: Array.from({ length: MAX_WIDTH * MAX_HEIGHT }, () => Math.floor(random() * MAX_COLOURS)),
    };
    const payload = await encodePattern(largest, { progress: 0, direction: 'ltr' });

    // Warm up, as a Worker isolate serving several previews would be.
    await shareImagePng((await decodePattern(payload)).pattern);
    const start = performance.now();
    await shareImagePng((await decodePattern(payload)).pattern);
    const elapsed = performance.now() - start;
    console.log(`Share Image for ${MAX_WIDTH} × ${MAX_HEIGHT}, ${MAX_COLOURS} colours: ${elapsed.toFixed(1)} ms`);
    // Wall time here only approximates the Worker's CPU time; the real check is in the Cloudflare dashboard.
    expect(elapsed).toBeLessThan(50);
  });
});
