import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodePattern, encodePattern } from './codec';
import {
  GALLERY_NAME,
  type GalleryData,
  GalleryError,
  type GalleryRequest,
  handleGalleryRequest,
  parseGalleryRequest,
  passphraseMatches,
  toGalleryName,
} from './galleryData';
import { patternFromRows } from './testPatterns';

const seed: GalleryData = JSON.parse(readFileSync(new URL('../../scripts/gallery-seed.json', import.meta.url), 'utf8'));

const START = { progress: 0, direction: 'ltr' } as const;
let red: string;
let redRenamed: string;
let green: string;

beforeAll(async () => {
  red = await encodePattern(patternFromRows(['RR', 'RG'], 'Czerwony'), START);
  // The Same Pattern under another name and with progress.
  redRenamed = await encodePattern(patternFromRows(['RR', 'RG'], 'Inna nazwa'), { progress: 1, direction: 'rtl' });
  green = await encodePattern(patternFromRows(['GG', 'GR']), START);
});

const gallery = (): GalleryData => ({
  revision: 3,
  entries: [
    { name: 'czerwony', payload: red },
    { name: 'zielony', payload: green },
  ],
});

async function apply(request: GalleryRequest) {
  const result = await handleGalleryRequest(gallery(), request);
  if (!('gallery' in result)) throw new Error('expected a changed gallery');
  return result.gallery;
}

async function refusal(request: GalleryRequest): Promise<number> {
  try {
    await handleGalleryRequest(gallery(), request);
  } catch (e) {
    if (e instanceof GalleryError) return e.status;
    throw e;
  }
  throw new Error('expected a refusal');
}

const names = (data: GalleryData) => data.entries.map((e) => e.name);

describe('toGalleryName', () => {
  it('lower-cases, replaces Polish letters, turns spaces and hyphens into underscores', () => {
    expect(toGalleryName('Liście 2')).toBe('liscie_2');
    expect(toGalleryName('Żółw-Łódź')).toBe('zolw_lodz');
  });

  it('drops any other character', () => {
    expect(toGalleryName('Kot (nowy)!')).toBe('kot_nowy');
  });

  it('keeps a trailing underscore while typing', () => {
    expect(toGalleryName('kot ')).toBe('kot_');
  });
});

describe('GALLERY_NAME', () => {
  it('needs a leading letter', () => {
    expect(GALLERY_NAME.test('kot_2')).toBe(true);
    expect(GALLERY_NAME.test('2024_kot')).toBe(false);
    expect(GALLERY_NAME.test('_kot')).toBe(false);
    expect(GALLERY_NAME.test('')).toBe(false);
  });
});

describe('the imported Gallery', () => {
  it('has valid names and payloads that all decode, so the import cannot break the Gallery', async () => {
    const failed: string[] = [];
    for (const { name, payload } of seed.entries) {
      if (!GALLERY_NAME.test(name)) failed.push(`${name}: name`);
      await decodePattern(payload).catch((e) => failed.push(`${name}: ${e.message}`));
    }
    expect(failed).toEqual([]);
    expect(new Set(names(seed)).size).toBe(seed.entries.length);
  });
});

describe('handleGalleryRequest', () => {
  it('adds a new entry at the top and bumps the revision', async () => {
    const blue = await encodePattern(patternFromRows(['BB']), START);
    const next = await apply({ revision: 3, action: 'add', name: 'niebieski', payload: blue });
    expect(next.revision).toBe(4);
    expect(names(next)).toEqual(['niebieski', 'czerwony', 'zielony']);
  });

  it('refuses a taken name, an invalid name and an undecodable payload', async () => {
    expect(await refusal({ revision: 3, action: 'add', name: 'zielony', payload: red })).toBe(422);
    expect(await refusal({ revision: 3, action: 'add', name: '2kot', payload: red })).toBe(422);
    expect(await refusal({ revision: 3, action: 'add', name: 'kot', payload: 'AAAA' })).toBe(422);
    expect(await refusal({ revision: 3, action: 'add', name: 'kot', payload: "AA'A" })).toBe(422);
  });

  it('refuses any change based on an older revision', async () => {
    expect(await refusal({ revision: 2, action: 'delete', name: 'zielony' })).toBe(409);
  });

  it('replaces a payload in place', async () => {
    const next = await apply({ revision: 3, action: 'replace', name: 'czerwony', payload: redRenamed });
    expect(next.entries[0]).toEqual({ name: 'czerwony', payload: redRenamed });
  });

  it('renames in place, refusing a taken name', async () => {
    expect(names(await apply({ revision: 3, action: 'rename', name: 'zielony', newName: 'trawa' }))).toEqual(['czerwony', 'trawa']);
    expect(await refusal({ revision: 3, action: 'rename', name: 'zielony', newName: 'czerwony' })).toBe(422);
  });

  it('deletes, and treats a missing entry as a stale Gallery', async () => {
    expect(names(await apply({ revision: 3, action: 'delete', name: 'czerwony' }))).toEqual(['zielony']);
    expect(await refusal({ revision: 3, action: 'delete', name: 'brak' })).toBe(409);
  });

  it('reorders only when given exactly the current names', async () => {
    expect(names(await apply({ revision: 3, action: 'reorder', names: ['zielony', 'czerwony'] }))).toEqual(['zielony', 'czerwony']);
    expect(await refusal({ revision: 3, action: 'reorder', names: ['zielony'] })).toBe(409);
    expect(await refusal({ revision: 3, action: 'reorder', names: ['zielony', 'zielony'] })).toBe(409);
  });

  it('checks a name and payload without changing anything', async () => {
    const check = (name: string, payload: string) => handleGalleryRequest(gallery(), { revision: 3, action: 'check', name, payload });
    expect(await check('nowy', green)).toEqual({ check: { taken: false, identical: false, samePattern: ['zielony'] } });
    expect(await check('czerwony', red)).toEqual({ check: { taken: true, identical: true, samePattern: [] } });
    expect(await check('zielony', redRenamed)).toEqual({ check: { taken: true, identical: false, samePattern: ['czerwony'] } });
  });
});

describe('parseGalleryRequest', () => {
  it('accepts well-formed requests', () => {
    const body = { revision: 1, action: 'reorder', names: ['a', 'b'], extra: true };
    expect(parseGalleryRequest(body)).toEqual({ revision: 1, action: 'reorder', names: ['a', 'b'] });
  });

  it('refuses anything else', () => {
    for (const body of [null, 'x', { action: 'add' }, { revision: 1, action: 'drop', name: 'a' }, { revision: 1, action: 'add', name: 'a' }]) {
      expect(() => parseGalleryRequest(body)).toThrow(GalleryError);
    }
  });
});

describe('passphraseMatches', () => {
  it('accepts only the exact Passphrase', async () => {
    expect(await passphraseMatches('koraliki', 'koraliki')).toBe(true);
    expect(await passphraseMatches('koralik', 'koraliki')).toBe(false);
    expect(await passphraseMatches('', 'koraliki')).toBe(false);
  });

  it('refuses everything while no Passphrase is set', async () => {
    expect(await passphraseMatches('', '')).toBe(false);
  });
});
