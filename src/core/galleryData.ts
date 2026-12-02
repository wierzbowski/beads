import { decodePattern } from './codec';
import { fingerprint } from './fingerprint';
import { compareNames, normaliseForSearch } from './nameSearch';

/**
 * The Gallery as stored in one KV value (ADR-0008), and the changes the Worker accepts to it.
 * Every change names the revision it was based on, so two people editing at once can't silently overwrite each other.
 */

/** A Gallery Name: a–z, digits and `_`, starting with a letter. */
export const GALLERY_NAME = /^[a-z][a-z0-9_]*$/;
const PAYLOAD = /^[A-Za-z0-9_-]+$/;

/** Converts typed text towards a Gallery Name: `Liście 2` → `liscie_2`. The result may still need a leading letter. */
export function toGalleryName(text: string): string {
  return text
    .toLocaleLowerCase('pl')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // ł has no decomposed form, so NFD leaves it alone.
    .replace(/ł/g, 'l')
    .replace(/[\s-]/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

export interface GalleryEntry {
  /** The Gallery's name for the pattern, which may differ from the name inside the payload. */
  name: string;
  payload: string;
  /** Left out when the entry has no Tags. */
  tags?: string[];
}

export const MAX_TAG_LENGTH = 30;
export const MAX_TAGS = 10;

/** Trims, collapses spaces and lower-cases typed text towards a Tag; empty when nothing is left. */
export function toTag(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pl');
}

/** Tags that differ only in case or diacritics are the same Tag. */
export function sameTag(a: string, b: string): boolean {
  return normaliseForSearch(a) === normaliseForSearch(b);
}

/** Labels of the tag filter's own chips, so no Tag may be named like them. */
export const RESERVED_TAGS = ['Wszystkie', 'Nieotagowane'];

export function isReservedTag(tag: string): boolean {
  return RESERVED_TAGS.some((reserved) => sameTag(reserved, tag));
}

export interface TagCount {
  tag: string;
  count: number;
}

/** Every Tag the given entries have, in alphabetical order, with how many of them have it. */
export function tagCounts(entries: Pick<GalleryEntry, 'tags'>[]): TagCount[] {
  const counts = new Map<string, number>();
  for (const entry of entries) for (const tag of entry.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => compareNames(a.tag, b.tag));
}

export interface GalleryData {
  revision: number;
  /** In Gallery Order. */
  entries: GalleryEntry[];
}

export const EMPTY_GALLERY: GalleryData = { revision: 0, entries: [] };

export type GalleryChange =
  | { action: 'add'; name: string; payload: string }
  | { action: 'replace'; name: string; payload: string }
  | { action: 'rename'; name: string; newName: string }
  | { action: 'delete'; name: string }
  | { action: 'reorder'; names: string[] }
  | { action: 'tags'; name: string; tags: string[] };

export type GalleryRequest = { revision: number } & (GalleryChange | { action: 'check'; name: string; payload: string });

export interface GalleryCheck {
  /** The name is already in the Gallery. */
  taken: boolean;
  /** The name is taken by exactly this payload. */
  identical: boolean;
  /** Other gallery names holding the Same Pattern. */
  samePattern: string[];
}

export type GalleryResponse = { gallery: GalleryData } | { check: GalleryCheck };

/** A refused change; `status` is the HTTP status the Worker answers with. */
export class GalleryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const STALE_REVISION_MESSAGE = 'Galeria zmieniła się, odśwież.';

/** Applies one request to the stored Gallery; `check` writes nothing. */
export async function handleGalleryRequest(gallery: GalleryData, request: GalleryRequest): Promise<GalleryResponse> {
  if (request.revision !== gallery.revision) throw new GalleryError(409, STALE_REVISION_MESSAGE);
  if (request.action === 'check') {
    await validPayload(request.payload);
    return { check: await checkEntry(gallery, request.name, request.payload) };
  }
  return { gallery: { revision: gallery.revision + 1, entries: await changedEntries(gallery.entries, request) } };
}

async function checkEntry(gallery: GalleryData, name: string, payload: string): Promise<GalleryCheck> {
  const existing = gallery.entries.find((e) => e.name === name);
  const id = await payloadFingerprint(payload);
  const samePattern: string[] = [];
  for (const entry of gallery.entries) {
    if (entry.name === name) continue;
    // A broken entry can't be the Same Pattern; it can still be deleted from the Gallery.
    if ((await payloadFingerprint(entry.payload).catch(() => null)) === id) samePattern.push(entry.name);
  }
  return { taken: existing !== undefined, identical: existing?.payload === payload, samePattern };
}

async function changedEntries(entries: GalleryEntry[], change: GalleryChange): Promise<GalleryEntry[]> {
  switch (change.action) {
    case 'add':
      validName(change.name);
      await validPayload(change.payload);
      if (find(entries, change.name)) throw new GalleryError(422, `Nazwa „${change.name}” jest już w galerii.`);
      return [{ name: change.name, payload: change.payload }, ...entries];
    case 'replace':
      await validPayload(change.payload);
      existing(entries, change.name);
      return entries.map((e) => (e.name === change.name ? { ...e, payload: change.payload } : e));
    case 'rename':
      existing(entries, change.name);
      validName(change.newName);
      if (change.newName === change.name) return entries;
      if (find(entries, change.newName)) throw new GalleryError(422, `Nazwa „${change.newName}” jest już w galerii.`);
      return entries.map((e) => (e.name === change.name ? { ...e, name: change.newName } : e));
    case 'delete':
      existing(entries, change.name);
      return entries.filter((e) => e.name !== change.name);
    case 'reorder': {
      const sameNames =
        change.names.length === entries.length && new Set(change.names).size === entries.length && change.names.every((n) => find(entries, n));
      if (!sameNames) throw new GalleryError(409, STALE_REVISION_MESSAGE);
      return change.names.map((n) => find(entries, n)!);
    }
    case 'tags': {
      existing(entries, change.name);
      const tags = cleanTags(entries, change.name, change.tags);
      return entries.map((e) => {
        if (e.name !== change.name) return e;
        const { tags: _, ...rest } = e;
        return tags.length > 0 ? { ...rest, tags } : rest;
      });
    }
  }
}

/** The Tags as they will be stored: cleaned, without duplicates, spelled as the rest of the Gallery already spells them. */
function cleanTags(entries: GalleryEntry[], name: string, given: string[]): string[] {
  // The entry's own Tags are left out, so a misspelt Tag used nowhere else can be corrected.
  const spellings = entries.filter((e) => e.name !== name).flatMap((e) => e.tags ?? []);
  const tags: string[] = [];
  for (const text of given) {
    const tag = toTag(text);
    if (!tag || tags.some((t) => sameTag(t, tag))) continue;
    if (isReservedTag(tag)) throw new GalleryError(422, `„${tag}” nie może być tagiem.`);
    if ([...tag].length > MAX_TAG_LENGTH) throw new GalleryError(422, `Tag „${tag}” jest za długi (najwyżej ${MAX_TAG_LENGTH} znaków).`);
    tags.push(spellings.find((t) => sameTag(t, tag)) ?? tag);
  }
  if (tags.length > MAX_TAGS) throw new GalleryError(422, `Wzór może mieć najwyżej ${MAX_TAGS} tagów.`);
  return tags;
}

function find(entries: GalleryEntry[], name: string): GalleryEntry | undefined {
  return entries.find((e) => e.name === name);
}

function existing(entries: GalleryEntry[], name: string) {
  if (!find(entries, name)) throw new GalleryError(409, STALE_REVISION_MESSAGE);
}

function validName(name: string) {
  if (!GALLERY_NAME.test(name)) throw new GalleryError(422, `Nieprawidłowa nazwa w galerii: „${name}”.`);
}

async function validPayload(payload: string) {
  if (!PAYLOAD.test(payload)) throw new GalleryError(422, 'Nieprawidłowy link do wzoru.');
  try {
    await decodePattern(payload);
  } catch (e) {
    throw new GalleryError(422, e instanceof Error ? e.message : 'Nieprawidłowy link do wzoru.');
  }
}

async function payloadFingerprint(payload: string): Promise<string> {
  return fingerprint((await decodePattern(payload)).pattern);
}

/** Reads a request body, refusing anything that isn't a well-formed request. */
export function parseGalleryRequest(body: unknown): GalleryRequest {
  const invalid = () => new GalleryError(400, 'Nieprawidłowe żądanie.');
  if (typeof body !== 'object' || body === null) throw invalid();
  const r = body as Record<string, unknown>;
  const isString = (v: unknown): v is string => typeof v === 'string';
  if (typeof r.revision !== 'number') throw invalid();
  switch (r.action) {
    case 'check':
    case 'add':
    case 'replace':
      if (!isString(r.name) || !isString(r.payload)) throw invalid();
      return { revision: r.revision, action: r.action, name: r.name, payload: r.payload };
    case 'rename':
      if (!isString(r.name) || !isString(r.newName)) throw invalid();
      return { revision: r.revision, action: r.action, name: r.name, newName: r.newName };
    case 'delete':
      if (!isString(r.name)) throw invalid();
      return { revision: r.revision, action: r.action, name: r.name };
    case 'reorder':
      if (!Array.isArray(r.names) || !r.names.every(isString)) throw invalid();
      return { revision: r.revision, action: r.action, names: r.names };
    case 'tags':
      if (!isString(r.name) || !Array.isArray(r.tags) || !r.tags.every(isString)) throw invalid();
      return { revision: r.revision, action: r.action, name: r.name, tags: r.tags };
    default:
      throw invalid();
  }
}

/** Compares the given Passphrase with the expected one without leaking, through timing, how much of it matched. */
export async function passphraseMatches(given: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  // Hashing first gives both the same length, so the comparison below always takes the same time.
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
