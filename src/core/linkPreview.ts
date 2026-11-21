import { SHARE_IMAGE_PX } from './shareImage';
import type { Pattern } from './pattern';

/** Open Graph tags the Worker puts into the served page, so messaging apps show a link preview (ADR-0009). */
export interface PreviewTags {
  title: string;
  description: string;
  url: string;
  image: string;
  imageSize?: number;
}

const APP_TITLE = 'Koraliki';

export function defaultPreviewTags(origin: string, url: string): PreviewTags {
  return { title: APP_TITLE, description: 'Wzory na krosno koralikowe', url, image: `${origin}/og.png` };
}

export function patternPreviewTags(origin: string, url: string, pattern: Pattern, fingerprint: string, payload: string): PreviewTags {
  return {
    title: pattern.name.trim() || APP_TITLE,
    description: `${pattern.width} × ${pattern.height} · ${colourCount(pattern.palette.length)}`,
    url,
    image: `${origin}/img/${fingerprint}.png?p=${payload}`,
    imageSize: SHARE_IMAGE_PX,
  };
}

/** `1 kolor`, `3 kolory`, `5 kolorów`, `22 kolory`, following Polish plural rules. */
export function colourCount(n: number): string {
  const tens = n % 100;
  const units = n % 10;
  if (n === 1) return '1 kolor';
  if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return `${n} kolory`;
  return `${n} kolorów`;
}

export function previewMetaHtml(tags: PreviewTags): string {
  const properties: [string, string][] = [
    ['og:title', tags.title],
    ['og:description', tags.description],
    ['og:type', 'website'],
    ['og:url', tags.url],
    ['og:image', tags.image],
  ];
  if (tags.imageSize) {
    properties.push(['og:image:width', String(tags.imageSize)], ['og:image:height', String(tags.imageSize)]);
  }
  return properties.map(([property, content]) => `<meta property="${property}" content="${escapeAttribute(content)}" />`).join('\n');
}

export function escapeAttribute(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
