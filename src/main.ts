import './style.css';
import { decodePattern, PatternLinkError } from './core/codec';
import { CREATOR_PATH, galleryNameFromPath, PATTERN_PATH, patternLinkPath } from './core/links';
import { renderCrafting } from './ui/crafting';
import { renderCreator } from './ui/creator';
import { h } from './ui/dom';
import { renderGallery } from './ui/gallery';
import { fetchGallery } from './ui/galleryApi';

const app = document.getElementById('app')!;

/** Every view is a page of its own (ADR-0008), so the route is read once, on load. */
async function route() {
  const path = location.pathname;
  if (path === CREATOR_PATH) return show(() => renderCreator(app));
  if (path === PATTERN_PATH) return openPattern(new URLSearchParams(location.search).get('p'));

  const galleryName = galleryNameFromPath(path);
  if (galleryName === null) return show(() => renderGallery(app));
  let payload: string | null;
  try {
    payload = await galleryPayload(galleryName);
  } catch {
    return show(() => renderLinkError('Nie udało się wczytać galerii.', 'Sprawdź połączenie i spróbuj ponownie.'));
  }
  if (!payload) {
    history.replaceState(null, '', '/');
    return show(() => renderGallery(app, { notice: 'Nie ma takiego wzoru w galerii.' }));
  }
  // From here on the address names this exact pattern, so history and tabs keep it even if the entry is replaced.
  history.replaceState(null, '', patternLinkPath(payload));
  return openPattern(payload);
}

/**
 * The payload of a Gallery entry: the Worker puts it into the page it serves (empty for an unknown name);
 * without it, the Gallery is asked directly.
 */
async function galleryPayload(name: string): Promise<string | null> {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="beads-gallery-payload"]');
  if (meta) return meta.content || null;
  const gallery = await fetchGallery();
  return gallery.entries.find((e) => e.name === name)?.payload ?? null;
}

async function openPattern(payload: string | null) {
  try {
    if (!payload) throw new PatternLinkError('Link nie zawiera wzoru.');
    const decoded = await decodePattern(payload);
    show(() => renderCrafting(app, decoded));
  } catch (e) {
    const message = e instanceof PatternLinkError ? e.message : 'Nieznany błąd.';
    show(() => renderLinkError(message, 'Sprawdź, czy link został skopiowany w całości.'));
  }
}

function show(render: () => () => void) {
  app.replaceChildren();
  render();
}

function renderLinkError(message: string, hint: string): () => void {
  document.title = 'Błąd · Koraliki';
  const screen = h(
    'div',
    { class: 'creator' },
    h('h1', {}, 'Nie udało się otworzyć wzoru'),
    h(
      'section',
      { class: 'card' },
      h('p', { class: 'error' }, message),
      h('p', { class: 'muted' }, hint),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: '/' }, 'Galeria'), h('a', { class: 'btn', href: CREATOR_PATH }, 'Przejdź do kreatora')),
    ),
  );
  app.appendChild(screen);
  return () => screen.remove();
}

route();
