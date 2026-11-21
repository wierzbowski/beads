import { describe, expect, it } from 'vitest';
import { galleryLinkPath, galleryNameFromPath, patternLinkUrl, payloadFromLink } from './links';

const ORIGIN = 'https://beads.wierzbowski.workers.dev';

describe('Pattern Link', () => {
  it('builds and parses links', () => {
    const url = patternLinkUrl(ORIGIN, 'abc-_123');
    expect(url).toBe(`${ORIGIN}/w?p=abc-_123`);
    expect(payloadFromLink(url)).toBe('abc-_123');
    expect(payloadFromLink('?p=xyz')).toBe('xyz');
  });

  it('ignores anything after a hash', () => {
    expect(payloadFromLink(`${ORIGIN}/w?p=xyz#top`)).toBe('xyz');
  });

  it('returns null without a payload', () => {
    expect(payloadFromLink(`${ORIGIN}/`)).toBeNull();
    expect(payloadFromLink('')).toBeNull();
    expect(payloadFromLink('?')).toBeNull();
  });

  it('no longer reads the old hash links', () => {
    expect(payloadFromLink('https://wierzbowski.github.io/beads/#p=xyz')).toBeNull();
  });
});

describe('Gallery Link', () => {
  it('round-trips a gallery name through the path', () => {
    expect(galleryLinkPath('mario_60')).toBe('/g/mario_60');
    expect(galleryNameFromPath('/g/mario_60')).toBe('mario_60');
  });

  it('is null for other paths', () => {
    expect(galleryNameFromPath('/')).toBeNull();
    expect(galleryNameFromPath('/w')).toBeNull();
  });

  it('treats a malformed path as an unknown name', () => {
    expect(galleryNameFromPath('/g/%E0%A4%A')).toBe('');
  });
});
