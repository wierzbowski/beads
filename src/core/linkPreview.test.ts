import { describe, expect, it } from 'vitest';
import { colourCount, defaultPreviewTags, patternPreviewTags, previewMetaHtml } from './linkPreview';
import { patternFromRows } from './testPatterns';

const ORIGIN = 'https://beads.wierzbowski.workers.dev';

describe('colourCount', () => {
  it('follows Polish plural rules', () => {
    expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 32].map(colourCount)).toEqual([
      '1 kolor',
      '2 kolory',
      '4 kolory',
      '5 kolorów',
      '11 kolorów',
      '12 kolorów',
      '14 kolorów',
      '21 kolorów',
      '22 kolory',
      '25 kolorów',
      '32 kolory',
    ]);
  });
});

describe('patternPreviewTags', () => {
  const pattern = patternFromRows(['RGB', 'RRR'], 'Mario');
  const url = `${ORIGIN}/w?p=abc`;

  it('describes the pattern and points the image at its fingerprint and payload', () => {
    expect(patternPreviewTags(ORIGIN, url, pattern, '0123456789abcdef', 'abc')).toEqual({
      title: 'Mario',
      description: '3 × 2 · 3 kolory',
      url,
      image: `${ORIGIN}/img/0123456789abcdef.png?p=abc`,
      imageSize: 600,
    });
  });

  it('falls back to the app name for an unnamed pattern', () => {
    expect(patternPreviewTags(ORIGIN, url, { ...pattern, name: '  ' }, 'f', 'abc').title).toBe('Koraliki');
  });
});

describe('previewMetaHtml', () => {
  it('writes the generic card without image size', () => {
    const html = previewMetaHtml(defaultPreviewTags(ORIGIN, `${ORIGIN}/`));
    expect(html).toContain(`<meta property="og:image" content="${ORIGIN}/og.png" />`);
    expect(html).not.toContain('og:image:width');
  });

  it('escapes pattern names', () => {
    const tags = { ...defaultPreviewTags(ORIGIN, ORIGIN), title: 'Kot "Filemon" <3 & Bonifacy' };
    expect(previewMetaHtml(tags)).toContain('content="Kot &quot;Filemon&quot; &lt;3 &amp; Bonifacy"');
  });
});
