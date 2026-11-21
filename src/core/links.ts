/**
 * Shapes of the app's links (ADR-0008). The payload travels in the query string, where the Worker can read it
 * to build a link preview; Gallery Links name an entry instead and always open its current pattern.
 */
export const PATTERN_PATH = '/w';
export const CREATOR_PATH = '/kreator';
const GALLERY_PREFIX = '/g/';

export function patternLinkPath(payload: string): string {
  return `${PATTERN_PATH}?p=${payload}`;
}

export function patternLinkUrl(origin: string, payload: string): string {
  return origin + patternLinkPath(payload);
}

export function galleryLinkPath(name: string): string {
  return GALLERY_PREFIX + encodeURIComponent(name);
}

/** The gallery name a Gallery Link's path points at; null for any other path. */
export function galleryNameFromPath(pathname: string): string | null {
  if (!pathname.startsWith(GALLERY_PREFIX)) return null;
  try {
    return decodeURIComponent(pathname.slice(GALLERY_PREFIX.length));
  } catch {
    return '';
  }
}

/** Extracts the payload from a full Pattern Link or its query string; null if there is none. */
export function payloadFromLink(link: string): string | null {
  const queryStart = link.indexOf('?');
  if (queryStart < 0) return null;
  const query = link.slice(queryStart + 1).split('#')[0];
  const payload = new URLSearchParams(query).get('p');
  return payload ? payload.trim() : null;
}
