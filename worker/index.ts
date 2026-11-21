import { decodePattern, type DecodedLink } from '../src/core/codec';
import { fingerprint } from '../src/core/fingerprint';
import {
  EMPTY_GALLERY,
  type GalleryData,
  GalleryError,
  handleGalleryRequest,
  parseGalleryRequest,
  passphraseMatches,
} from '../src/core/galleryData';
import { defaultPreviewTags, escapeAttribute, patternPreviewTags, previewMetaHtml, type PreviewTags } from '../src/core/linkPreview';
import { galleryNameFromPath, PATTERN_PATH } from '../src/core/links';
import { shareImagePng } from '../src/core/shareImage';

/**
 * Serves the app on Cloudflare (ADR-0008): static assets, the Gallery API, pages with per-pattern Open Graph tags,
 * and Share Images (ADR-0009). Only the paths in `run_worker_first` reach this code; the rest are plain assets.
 */
interface Env {
  ASSETS: Fetcher;
  BEADS: KVNamespace;
  GALLERY_PASSPHRASE: string;
}

const GALLERY_KEY = 'gallery';
const IMAGE_PATH = /^\/img\/([0-9a-f]{16})\.png$/;
/** Where a Gallery Link's page carries its entry's payload; empty for an unknown name. */
const GALLERY_PAYLOAD_META = 'beads-gallery-payload';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/gallery') return galleryApi(request, env);
    const image = IMAGE_PATH.exec(url.pathname);
    if (image) return shareImage(url, image[1], env, ctx);
    if (url.pathname === PATTERN_PATH) return patternPage(url, url.searchParams.get('p'), env);
    const galleryName = galleryNameFromPath(url.pathname);
    if (galleryName !== null) return galleryLinkPage(url, galleryName, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

async function loadGallery(env: Env): Promise<GalleryData> {
  return (await env.BEADS.get<GalleryData>(GALLERY_KEY, 'json')) ?? EMPTY_GALLERY;
}

async function galleryApi(request: Request, env: Env): Promise<Response> {
  if (request.method === 'GET') return json(await loadGallery(env), 200);
  if (request.method !== 'POST') return json({ error: 'Nieobsługiwana metoda.' }, 405);

  const given = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
  if (!(await passphraseMatches(given, env.GALLERY_PASSPHRASE))) return json({ error: 'Nieprawidłowe hasło.' }, 401);

  try {
    const body = parseGalleryRequest(await request.json().catch(() => null));
    const result = await handleGalleryRequest(await loadGallery(env), body);
    if ('gallery' in result) await env.BEADS.put(GALLERY_KEY, JSON.stringify(result.gallery));
    return json(result, 200);
  } catch (e) {
    if (e instanceof GalleryError) return json({ error: e.message }, e.status);
    throw e;
  }
}

function json(body: unknown, status: number): Response {
  // Never cached, so a reload always shows the latest Gallery.
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** A stored Share Image, or one drawn from the payload and stored for next time. */
async function shareImage(url: URL, id: string, env: Env, ctx: ExecutionContext): Promise<Response> {
  const key = `img:${id}`;
  let png: ArrayBuffer | Uint8Array | null = await env.BEADS.get(key, 'arrayBuffer');
  if (!png) {
    const decoded = await decode(url.searchParams.get('p'));
    // A fingerprint always means the same image, so a payload of another pattern must not be stored under it.
    if (!decoded || fingerprint(decoded.pattern) !== id) return new Response('Nie znaleziono obrazu.', { status: 404 });
    png = await shareImagePng(decoded.pattern);
    ctx.waitUntil(env.BEADS.put(key, png));
  }
  return new Response(png, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' },
  });
}

async function decode(payload: string | null): Promise<DecodedLink | null> {
  if (!payload) return null;
  try {
    return await decodePattern(payload);
  } catch {
    return null;
  }
}

async function patternPage(url: URL, payload: string | null, env: Env): Promise<Response> {
  const decoded = await decode(payload);
  const tags =
    decoded && payload
      ? patternPreviewTags(url.origin, url.href, decoded.pattern, fingerprint(decoded.pattern), payload)
      : defaultPreviewTags(url.origin, url.href);
  return appPage(url, env, tags);
}

/** The app page with the entry's payload in it, so it opens without asking the Gallery API again. */
async function galleryLinkPage(url: URL, name: string, env: Env): Promise<Response> {
  const entry = (await loadGallery(env)).entries.find((e) => e.name === name);
  const decoded = await decode(entry?.payload ?? null);
  const tags =
    entry && decoded
      ? patternPreviewTags(url.origin, url.href, decoded.pattern, fingerprint(decoded.pattern), entry.payload)
      : defaultPreviewTags(url.origin, url.href);
  const extra = `<meta name="${GALLERY_PAYLOAD_META}" content="${escapeAttribute(entry?.payload ?? '')}" />`;
  // The entry can be replaced at any time, so the page must not be cached.
  return appPage(url, env, tags, extra, 'no-store');
}

/** `index.html` with its Open Graph tags swapped for the given ones. */
async function appPage(url: URL, env: Env, tags: PreviewTags, extraHead = '', cacheControl?: string): Promise<Response> {
  const index = await env.ASSETS.fetch(new URL('/', url));
  const page = new HTMLRewriter()
    .on('meta[property^="og:"]', {
      element(el) {
        el.remove();
      },
    })
    .on('head', {
      element(el) {
        el.append(previewMetaHtml(tags) + extraHead, { html: true });
      },
    })
    .transform(index);
  const response = new Response(page.body, page);
  if (cacheControl) response.headers.set('Cache-Control', cacheControl);
  return response;
}
