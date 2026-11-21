import { GALLERY_NAME, toGalleryName } from '../core/galleryData';
import type { Pattern } from '../core/pattern';
import { h } from './dom';
import { changeGallery, checkGalleryEntry, fetchGallery, isStaleGallery } from './galleryApi';

/** Dodaj do galerii (ADR-0008): adds or replaces a Gallery entry through the Worker, behind the Passphrase. */
export interface GalleryAdder {
  /** Sits in the share card's button row. */
  button: HTMLButtonElement;
  /** Name field, confirm button and messages, shown below the link once the button is clicked. */
  panel: HTMLElement;
  /** Called whenever the link changes; `null` while there is no shareable link. */
  setLink(pattern: Pattern | null, payload: string | null): void;
}

/** A warning the user has seen; confirming again with the same name and payload goes ahead. */
interface Pending {
  name: string;
  payload: string;
  action: 'add' | 'replace';
  /** The Gallery revision the warning was based on. */
  revision: number;
}

export function createGalleryAdder(): GalleryAdder {
  let pattern: Pattern | null = null;
  let payload: string | null = null;
  let pending: Pending | null = null;
  let busy = false;

  const nameInput = h('input', {
    class: 'input',
    placeholder: 'np. bransoletka_paski',
    oninput: () => {
      nameInput.value = toGalleryName(nameInput.value);
      reset();
    },
    onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && onConfirm(),
  });
  const confirmButton = h('button', { class: 'btn btn-primary', onclick: onConfirm }, 'Dodaj');
  const message = h('p', { class: 'small', hidden: true });
  const panel = h(
    'div',
    { class: 'gallery-adder', hidden: true },
    h('label', { class: 'field' }, h('span', {}, 'Nazwa w galerii'), h('div', { class: 'row' }, nameInput, confirmButton)),
    message,
  );
  const button = h('button', { class: 'btn', disabled: true, onclick: onOpen }, 'Dodaj do galerii');

  function onOpen() {
    if (panel.hidden) {
      panel.hidden = false;
      nameInput.value = toGalleryName(pattern?.name ?? '');
      reset();
    }
    nameInput.focus();
  }

  /** Forgets a seen warning after the name or the pattern changed. */
  function reset() {
    pending = null;
    confirmButton.textContent = 'Dodaj';
    message.hidden = true;
    updateConfirm();
  }

  function updateConfirm() {
    confirmButton.disabled = busy || !payload || !GALLERY_NAME.test(nameInput.value);
  }

  function show(text: string, kind: 'muted' | 'error') {
    message.textContent = text;
    message.className = `small ${kind}`;
    message.hidden = false;
  }

  async function onConfirm() {
    const name = nameInput.value;
    if (confirmButton.disabled || !payload) return;
    const current = payload;
    busy = true;
    updateConfirm();
    try {
      if (pending && pending.name === name && pending.payload === current) {
        await write(pending);
      } else {
        await check(name, current);
      }
    } catch (e) {
      if (isStaleGallery(e)) {
        // Changed by someone else since the check: the warnings may no longer hold, so start over.
        reset();
        show('Galeria zmieniła się w międzyczasie. Kliknij „Dodaj” ponownie.', 'error');
      } else {
        show(e instanceof Error ? e.message : String(e), 'error');
      }
    } finally {
      busy = false;
      updateConfirm();
    }
  }

  /** Asks the Worker about the name and pattern; writes straight away unless there is something to confirm. */
  async function check(name: string, newPayload: string) {
    const { revision } = await fetchGallery();
    const result = await checkGalleryEntry(revision, name, newPayload);
    if (!result) return;
    if (result.identical) return show(`„${name}” jest już w galerii.`, 'muted');

    const next: Pending = { name, payload: newPayload, action: result.taken ? 'replace' : 'add', revision };
    const warnings: string[] = [];
    if (result.taken) warnings.push(`Nazwa „${name}” jest już w galerii — „Zastąp” podmieni jej wzór.`);
    if (result.samePattern.length > 0) {
      warnings.push(`Ten wzór jest już w galerii jako ${result.samePattern.map((n) => `„${n}”`).join(', ')}.`);
    }
    if (warnings.length === 0) return write(next);

    pending = next;
    confirmButton.textContent = result.taken ? 'Zastąp' : 'Dodaj mimo to';
    show(warnings.join(' '), 'error');
  }

  async function write({ name, payload: newPayload, action, revision }: Pending) {
    const gallery = await changeGallery({ revision, action, name, payload: newPayload });
    if (!gallery) return;
    pending = null;
    confirmButton.textContent = 'Dodaj';
    show(action === 'add' ? `Dodano „${name}” do galerii.` : `Zastąpiono „${name}” w galerii.`, 'muted');
  }

  return {
    button,
    panel,
    setLink(nextPattern, nextPayload) {
      const changed = nextPayload !== payload;
      pattern = nextPattern;
      payload = nextPayload;
      button.disabled = !nextPayload;
      if (changed) reset();
    },
  };
}
