import { decodePattern } from '../core/codec';
import { fingerprint } from '../core/fingerprint';
import {
  GALLERY_NAME,
  type GalleryChange,
  type GalleryData,
  type GalleryEntry,
  isReservedTag,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  sameTag,
  tagCounts,
  toGalleryName,
  toTag,
} from '../core/galleryData';
import { galleryLinkPath } from '../core/links';
import { compareNames, matchesName } from '../core/nameSearch';
import type { Pattern } from '../core/pattern';
import { localStateStore } from '../core/progress';
import { h } from './dom';
import { changeGallery, fetchGallery, isStaleGallery } from './galleryApi';
import { patternThumbnail } from './patternThumbnail';

type SortOrder = 'gallery' | 'name';

/** Kept across visits, so going Back from a pattern keeps the search, order and selected Tag. */
let lastQuery = '';
let lastOrder: SortOrder = 'gallery';
/** Stands for Nieotagowane in the selected Tag. */
const UNTAGGED = Symbol('untagged');
/** null for Wszystkie, UNTAGGED for Nieotagowane. */
let lastTag: string | typeof UNTAGGED | null = null;

export interface GalleryOptions {
  /** Shown above the tiles, e.g. after an unknown Gallery Link. */
  notice?: string;
}

export function renderGallery(root: HTMLElement, { notice }: GalleryOptions = {}): () => void {
  let active = true;
  let gallery: GalleryData | null = null;
  /** Decoded patterns by payload; null for a payload that doesn't decode. */
  const patterns = new Map<string, Pattern | null>();
  let editing = false;
  let saving = false;
  const store = localStateStore(window.localStorage);
  document.title = 'Galeria · Koraliki';

  const search = h('input', {
    type: 'search',
    class: 'input gallery-search',
    placeholder: 'Szukaj po nazwie…',
    ariaLabel: 'Szukaj po nazwie',
    value: lastQuery,
    oninput: () => {
      lastQuery = search.value;
      applyFilter();
    },
  });
  const order = h(
    'select',
    {
      class: 'input gallery-order',
      ariaLabel: 'Kolejność',
      onchange: () => {
        lastOrder = order.value as SortOrder;
        applyOrder();
      },
    },
    h('option', { value: 'gallery' }, 'Kolejność galerii'),
    h('option', { value: 'name' }, 'Alfabetycznie'),
  );
  order.value = lastOrder;
  const controls = h('div', { class: 'gallery-controls' }, search, order);
  const tagChips = h('div', { class: 'chips gallery-tags', hidden: true });
  const editButton = h('button', { class: 'btn', disabled: true, onclick: toggleEditing }, 'Edytuj');
  const editBar = h(
    'div',
    { class: 'gallery-edit-bar', hidden: true },
    h('p', { class: 'muted small' }, 'Przeciągnij ⠿ albo użyj ↑ ↓, aby zmienić kolejność. Zmiany zapisują się od razu.'),
    h('button', { class: 'btn', onclick: onExport }, 'Eksportuj'),
  );
  const editError = h('p', { class: 'error small', hidden: true });
  const grid = h('div', { class: 'gallery-grid' });
  const status = h('div', { class: 'muted gallery-message' }, 'Wczytywanie galerii…');

  const screen = h(
    'div',
    { class: 'gallery' },
    h('header', { class: 'page-header' }, h('h1', {}, 'Galeria wzorów'), editButton),
    notice && h('p', { class: 'notice' }, notice),
    controls,
    tagChips,
    editBar,
    editError,
    grid,
    status,
    h('footer', { class: 'gallery-footer' }, h('a', { class: 'muted small', href: '/kreator' }, 'Kreator')),
  );
  root.appendChild(screen);

  /** In gallery order, while not editing. */
  let tiles: { name: string; tags: string[]; element: HTMLElement }[] = [];

  function showStatus(...content: (string | Node)[]) {
    status.replaceChildren(...content);
    status.hidden = content.length === 0;
  }

  /**
   * Wszystkie, Nieotagowane (when some tiles have no Tags), then one chip per Tag, counting only the entries shown as tiles.
   * A selection that is gone falls back to Wszystkie.
   */
  function renderTagChips() {
    const counts = tagCounts(tiles);
    const untagged = tiles.filter((t) => t.tags.length === 0).length;
    if (lastTag === UNTAGGED ? untagged === 0 : lastTag !== null && !counts.some((c) => c.tag === lastTag)) lastTag = null;
    const chip = (tag: typeof lastTag, label: string) =>
      h(
        'button',
        {
          class: 'chip tag-chip',
          ariaPressed: String(tag === lastTag),
          onclick: () => {
            lastTag = tag;
            renderTagChips();
            applyFilter();
          },
        },
        label,
      );
    tagChips.replaceChildren(
      chip(null, `Wszystkie (${tiles.length})`),
      ...(untagged > 0 ? [chip(UNTAGGED, `Nieotagowane (${untagged})`)] : []),
      ...counts.map((c) => chip(c.tag, `${c.tag} (${c.count})`)),
    );
    tagChips.hidden = counts.length === 0;
  }

  function hasSelectedTag(tags: string[]): boolean {
    if (lastTag === null) return true;
    if (lastTag === UNTAGGED) return tags.length === 0;
    return tags.includes(lastTag);
  }

  function applyFilter() {
    if (editing || !gallery) return;
    let visible = 0;
    for (const tile of tiles) {
      tile.element.hidden = !matchesName(tile.name, search.value) || !hasSelectedTag(tile.tags);
      if (!tile.element.hidden) visible++;
    }
    if (visible > 0) showStatus();
    else showStatus(tiles.length === 0 ? 'Brak wzorów w galerii.' : 'Nie znaleziono wzorów.');
  }

  function applyOrder() {
    if (editing) return;
    const sorted = order.value === 'name' ? [...tiles].sort((a, b) => compareNames(a.name, b.name)) : tiles;
    grid.replaceChildren(...sorted.map((t) => t.element));
  }

  async function load() {
    showStatus('Wczytywanie galerii…');
    try {
      const data = await fetchGallery();
      await decodeAll(data);
      if (!active) return;
      gallery = data;
      editButton.disabled = false;
      render();
    } catch {
      if (!active) return;
      showStatus('Nie udało się wczytać galerii. ', h('button', { class: 'btn', onclick: load }, 'Spróbuj ponownie'));
    }
  }

  async function decodeAll(data: GalleryData) {
    await Promise.all(
      data.entries
        .filter((e) => !patterns.has(e.payload))
        .map(async (e) => {
          const pattern = await decodePattern(e.payload).then((d) => d.pattern, () => null);
          patterns.set(e.payload, pattern);
        }),
    );
  }

  function render() {
    if (!gallery) return;
    controls.hidden = editing;
    editBar.hidden = !editing;
    editButton.textContent = editing ? 'Gotowe' : 'Edytuj';
    if (editing) {
      tagChips.hidden = true;
      // Always the whole Gallery in Gallery Order, so what is moved is what is saved.
      grid.replaceChildren(...gallery.entries.map((entry, index) => editTile(entry, index)));
      showStatus(...(gallery.entries.length === 0 ? ['Brak wzorów w galerii.'] : []));
      return;
    }
    // Patterns that don't decode are left out here; edit mode still shows them, so they can be deleted.
    tiles = gallery.entries.flatMap((entry) => {
      const pattern = patterns.get(entry.payload);
      if (!pattern) return [];
      const progress = store.load(fingerprint(pattern))?.progress ?? 0;
      const tags = entry.tags ?? [];
      return [{ name: entry.name, tags, element: galleryTile(entry.name, tags, pattern, progress) }];
    });
    renderTagChips();
    applyOrder();
    applyFilter();
  }

  function toggleEditing() {
    editing = !editing;
    editError.hidden = true;
    render();
  }

  /** Saves one change; the grid shows it is saving, and a failure puts the Gallery back as it was. */
  async function save(change: GalleryChange) {
    if (!gallery || saving) return;
    saving = true;
    grid.classList.add('saving');
    editError.hidden = true;
    try {
      const next = await changeGallery({ revision: gallery.revision, ...change });
      if (next) {
        await decodeAll(next);
        gallery = next;
      }
    } catch (e) {
      if (isStaleGallery(e)) {
        // Changed on another device: show what is there now, so the change can be made again.
        gallery = await fetchGallery().catch(() => gallery);
        if (gallery) await decodeAll(gallery);
        showEditError('Galeria zmieniła się w międzyczasie. Sprawdź ją i spróbuj ponownie.');
      } else {
        showEditError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      saving = false;
      grid.classList.remove('saving');
      if (active) render();
    }
  }

  function showEditError(text: string) {
    editError.textContent = text;
    editError.hidden = false;
  }

  function move(index: number, delta: number) {
    if (!gallery) return;
    const names = gallery.entries.map((e) => e.name);
    [names[index], names[index + delta]] = [names[index + delta], names[index]];
    save({ action: 'reorder', names });
  }

  function editTile(entry: GalleryEntry, index: number): HTMLElement {
    const pattern = patterns.get(entry.payload) ?? null;
    const count = gallery!.entries.length;
    const actions = h('div', { class: 'tile-actions' });
    const tile = h(
      'div',
      { class: 'tile tile-edit' },
      h(
        'div',
        { class: 'tile-tools' },
        h('button', { class: 'btn tile-handle', ariaLabel: 'Przeciągnij, aby przenieść', onpointerdown: (e: PointerEvent) => startDrag(e, tile) }, '⠿'),
        h('button', { class: 'btn', ariaLabel: 'Wyżej', disabled: index === 0, onclick: () => move(index, -1) }, '↑'),
        h('button', { class: 'btn', ariaLabel: 'Niżej', disabled: index === count - 1, onclick: () => move(index, 1) }, '↓'),
      ),
      h('div', { class: 'tile-preview' }, pattern ? patternThumbnail(pattern) : h('span', { class: 'muted small' }, 'Nie udało się odczytać wzoru')),
      h('div', { class: 'tile-name' }, entry.name),
      h('div', { class: 'muted small' }, pattern ? `${pattern.width} × ${pattern.height}` : '—'),
      (entry.tags?.length ?? 0) > 0 && h('div', { class: 'muted small tile-tags' }, entry.tags!.join(', ')),
      actions,
    );
    tile.dataset.name = entry.name;

    function showButtons() {
      actions.replaceChildren(
        h('button', { class: 'btn', onclick: showRename }, 'Zmień nazwę'),
        h('button', { class: 'btn', onclick: showTags }, 'Tagi'),
        h('button', { class: 'btn', onclick: showDelete }, 'Usuń'),
      );
    }

    /** Edits a copy of the entry's Tags; Zapisz saves the whole list, including a Tag still typed in the field. */
    function showTags() {
      const original = entry.tags ?? [];
      const tags = [...original];
      // As the Worker does, only other entries' spellings are suggested and reused.
      const known = tagCounts(gallery!.entries.filter((e) => e !== entry)).map((c) => c.tag);
      const chips = h('div', { class: 'chips' });
      const suggestions = h('datalist', { id: `tags-${index}` }, ...known.map((tag) => h('option', { value: tag })));
      const input = h('input', {
        class: 'input',
        placeholder: 'Nowy tag',
        ariaLabel: 'Nowy tag',
        maxLength: MAX_TAG_LENGTH,
        oninput: update,
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') add();
          if (e.key === 'Escape') showButtons();
        },
      });
      input.setAttribute('list', suggestions.id);
      const addButton = h('button', { class: 'btn tag-add', ariaLabel: 'Dodaj tag', onclick: add }, '+');
      const confirm = h('button', { class: 'btn btn-primary', onclick: () => save({ action: 'tags', name: entry.name, tags: withTyped() }) }, 'Zapisz');
      const reservedError = h('p', { class: 'error small', hidden: true });

      /** The list with the typed Tag added, spelled as the Gallery already spells it. */
      function withTyped(): string[] {
        const tag = toTag(input.value);
        if (!tag || tags.some((t) => sameTag(t, tag))) return tags;
        return [...tags, known.find((t) => sameTag(t, tag)) ?? tag];
      }

      function add() {
        const next = withTyped();
        if (isReservedTag(toTag(input.value)) || next.length > MAX_TAGS) return;
        tags.splice(0, tags.length, ...next);
        input.value = '';
        update();
        input.focus();
      }

      function update() {
        chips.replaceChildren(
          ...tags.map((tag, i) =>
            h(
              'span',
              { class: 'chip' },
              tag,
              h(
                'button',
                {
                  class: 'chip-remove',
                  ariaLabel: `Usuń tag ${tag}`,
                  onclick: () => {
                    tags.splice(i, 1);
                    update();
                  },
                },
                '×',
              ),
            ),
          ),
        );
        const next = withTyped();
        const typed = toTag(input.value);
        const reserved = isReservedTag(typed);
        reservedError.textContent = `„${typed}” nie może być tagiem.`;
        reservedError.hidden = !reserved;
        addButton.disabled = reserved || next === tags || next.length > MAX_TAGS;
        confirm.disabled = reserved || next.length > MAX_TAGS || (next.length === original.length && next.every((t, i) => t === original[i]));
      }

      actions.replaceChildren(
        chips,
        h('div', { class: 'row' }, input, addButton),
        reservedError,
        suggestions,
        h('div', { class: 'row' }, confirm, h('button', { class: 'btn', onclick: showButtons }, 'Anuluj')),
      );
      update();
      input.focus();
    }

    function showRename() {
      const confirm = h('button', { class: 'btn btn-primary', onclick: () => save({ action: 'rename', name: entry.name, newName: input.value }) }, 'Zapisz');
      const input = h('input', {
        class: 'input',
        value: entry.name,
        ariaLabel: 'Nowa nazwa w galerii',
        oninput: () => {
          input.value = toGalleryName(input.value);
          confirm.disabled = !GALLERY_NAME.test(input.value) || input.value === entry.name;
        },
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' && !confirm.disabled) confirm.click();
          if (e.key === 'Escape') showButtons();
        },
      });
      confirm.disabled = true;
      actions.replaceChildren(input, h('div', { class: 'row' }, confirm, h('button', { class: 'btn', onclick: showButtons }, 'Anuluj')));
      input.focus();
      input.select();
    }

    function showDelete() {
      actions.replaceChildren(
        h('p', { class: 'small' }, `Usunąć „${entry.name}”?`),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn btn-danger', onclick: () => save({ action: 'delete', name: entry.name }) }, 'Usuń'),
          h('button', { class: 'btn', onclick: showButtons }, 'Anuluj'),
        ),
      );
    }

    showButtons();
    return tile;
  }

  /** Drags a tile by its handle, with touch or mouse; the other tiles make room, and dropping saves the order. */
  function startDrag(e: PointerEvent, tile: HTMLElement) {
    if (saving || !gallery) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    tile.classList.add('dragging');
    const before = gallery.entries.map((entry) => entry.name);

    const onMove = (ev: PointerEvent) => {
      const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('.tile-edit');
      if (target && target !== tile && target.parentElement === grid) {
        const children = [...grid.children];
        const from = children.indexOf(tile);
        const to = children.indexOf(target);
        grid.insertBefore(tile, from < to ? target.nextSibling : target);
      }
      // Scrolls while held near the top or bottom edge, so a tile can travel the whole Gallery.
      const edge = 60;
      if (ev.clientY < edge) window.scrollBy(0, -12);
      else if (ev.clientY > window.innerHeight - edge) window.scrollBy(0, 12);
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      tile.classList.remove('dragging');
      const names = [...grid.children].map((el) => (el as HTMLElement).dataset.name!);
      if (names.some((name, i) => name !== before[i])) save({ action: 'reorder', names });
      else render();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  }

  function onExport() {
    if (!gallery) return;
    const blob = new Blob([JSON.stringify(gallery, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const date = new Date().toLocaleDateString('sv-SE');
    h('a', { href: url, download: `galeria-${date}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  load();

  return () => {
    active = false;
    screen.remove();
  };
}

function galleryTile(name: string, tags: string[], pattern: Pattern, progress: number) {
  const total = pattern.height;
  return h(
    'a',
    { class: 'tile', href: galleryLinkPath(name) },
    h('div', { class: 'tile-preview' }, patternThumbnail(pattern)),
    h('div', { class: 'tile-name' }, name),
    h('div', { class: 'muted small' }, `${pattern.width} × ${pattern.height}`),
    tags.length > 0 && h('div', { class: 'muted small tile-tags' }, tags.join(', ')),
    progress > 0 && tileProgress(progress, total),
  );
}

/** Progress saved on this device; nothing is shown for patterns never started. */
function tileProgress(done: number, total: number) {
  if (done >= total) return h('div', { class: 'tile-progress tile-done small' }, 'Ukończony');
  return h(
    'div',
    { class: 'tile-progress' },
    h('div', { class: 'progress-bar' }, h('div', { class: 'progress-fill', style: { width: `${(done / total) * 100}%` } })),
    h('span', { class: 'progress-text' }, `${done} / ${total}`),
  );
}
