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
  tagCounts,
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

  it('keeps Tags when replacing or renaming, and adds new entries without any', async () => {
    const tagged = await apply({ revision: 3, action: 'tags', name: 'czerwony', tags: ['retro'] });
    const run = (request: GalleryRequest) => handleGalleryRequest(tagged, { ...request, revision: 4 }).then((r) => ('gallery' in r ? r.gallery : null));
    expect((await run({ revision: 4, action: 'replace', name: 'czerwony', payload: redRenamed }))?.entries[0].tags).toEqual(['retro']);
    expect((await run({ revision: 4, action: 'rename', name: 'czerwony', newName: 'mak' }))?.entries[0]).toEqual({ name: 'mak', payload: red, tags: ['retro'] });
    const blue = await encodePattern(patternFromRows(['BB']), START);
    expect((await run({ revision: 4, action: 'add', name: 'niebieski', payload: blue }))?.entries[0]).toEqual({ name: 'niebieski', payload: blue });
  });

  it('checks a name and payload without changing anything', async () => {
    const check = (name: string, payload: string) => handleGalleryRequest(gallery(), { revision: 3, action: 'check', name, payload });
    expect(await check('nowy', green)).toEqual({ check: { taken: false, identical: false, samePattern: ['zielony'] } });
    expect(await check('czerwony', red)).toEqual({ check: { taken: true, identical: true, samePattern: [] } });
    expect(await check('zielony', redRenamed)).toEqual({ check: { taken: true, identical: false, samePattern: ['czerwony'] } });
  });
});

describe('tags', () => {
  const tagsOf = async (tags: string[], name = 'zielony', base = gallery()) => {
    const result = await handleGalleryRequest(base, { revision: base.revision, action: 'tags', name, tags });
    if (!('gallery' in result)) throw new Error('expected a changed gallery');
    return result.gallery.entries.find((e) => e.name === name)!.tags;
  };
  // The `tags` change never decodes payloads, so these entries need none.
  const withTags = (redTags: string[], greenTags: string[] = []): GalleryData => ({
    revision: 3,
    entries: [
      { name: 'czerwony', payload: '', tags: redTags },
      { name: 'zielony', payload: '', tags: greenTags },
    ],
  });

  it('trims, collapses spaces and lower-cases, dropping empty and duplicate Tags', async () => {
    expect(await tagsOf(['  Boże   Narodzenie ', '', ' ', 'RETRO', 'retro', 'Retró'])).toEqual(['boże narodzenie', 'retro']);
  });

  it('reuses the spelling another entry already has for a case- or diacritic-only difference', async () => {
    expect(await tagsOf(['Zwierzeta'], 'zielony', withTags(['zwierzęta']))).toEqual(['zwierzęta']);
  });

  it('lets an entry correct a spelling no other entry uses', async () => {
    expect(await tagsOf(['zwierzęta'], 'zielony', withTags([], ['zwierzeta']))).toEqual(['zwierzęta']);
  });

  it('stores an entry whose Tags are all removed without any', async () => {
    const result = await handleGalleryRequest(withTags(['retro'], ['retro']), { revision: 3, action: 'tags', name: 'zielony', tags: [] });
    expect('gallery' in result && result.gallery.entries[1]).toEqual({ name: 'zielony', payload: '' });
  });

  it('refuses a Tag longer than 30 characters and more than 10 Tags', async () => {
    expect(await tagsOf(['ą'.repeat(30)])).toEqual(['ą'.repeat(30)]);
    expect(await refusal({ revision: 3, action: 'tags', name: 'zielony', tags: ['a'.repeat(31)] })).toBe(422);
    const eleven = Array.from({ length: 11 }, (_, i) => `tag ${i}`);
    expect(await refusal({ revision: 3, action: 'tags', name: 'zielony', tags: eleven })).toBe(422);
    expect(await refusal({ revision: 3, action: 'tags', name: 'brak', tags: [] })).toBe(409);
  });

  it('refuses the tag filter labels Wszystkie and Nieotagowane, in any case or spelling', async () => {
    for (const tag of ['Wszystkie', 'wszystkie', 'NIEOTAGOWANE', ' nieotagowane '])
      expect(await refusal({ revision: 3, action: 'tags', name: 'zielony', tags: ['retro', tag] })).toBe(422);
  });
});

describe('tagCounts', () => {
  it('lists every Tag alphabetically, Polish letters in place, with how many entries have it', () => {
    const entries = [
      { name: 'a', payload: '', tags: ['retro', 'łąka'] },
      { name: 'b', payload: '', tags: ['retro', 'lato'] },
      { name: 'c', payload: '' },
    ];
    expect(tagCounts(entries)).toEqual([
      { tag: 'lato', count: 1 },
      { tag: 'łąka', count: 1 },
      { tag: 'retro', count: 2 },
    ]);
  });
});

describe('parseGalleryRequest', () => {
  it('accepts well-formed requests', () => {
    const body = { revision: 1, action: 'reorder', names: ['a', 'b'], extra: true };
    expect(parseGalleryRequest(body)).toEqual({ revision: 1, action: 'reorder', names: ['a', 'b'] });
    expect(parseGalleryRequest({ revision: 1, action: 'tags', name: 'a', tags: ['x'] })).toEqual({ revision: 1, action: 'tags', name: 'a', tags: ['x'] });
  });

  it('refuses anything else', () => {
    for (const body of [
      null,
      'x',
      { action: 'add' },
      { revision: 1, action: 'drop', name: 'a' },
      { revision: 1, action: 'add', name: 'a' },
      { revision: 1, action: 'tags', name: 'a', tags: [1] },
    ]) {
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
