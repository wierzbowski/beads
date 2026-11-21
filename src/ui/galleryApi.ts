import type { GalleryCheck, GalleryData, GalleryRequest } from '../core/galleryData';
import { h, showDialog } from './dom';

/** The Worker's Gallery API (ADR-0008): public reads, changes behind the Passphrase. */
const ENDPOINT = '/api/gallery';
const PASSPHRASE_KEY = 'beads-pref:passphrase';

export class GalleryApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** The Gallery changed since it was read (HTTP 409). */
export function isStaleGallery(e: unknown): boolean {
  return e instanceof GalleryApiError && e.status === 409;
}

export async function fetchGallery(): Promise<GalleryData> {
  let res: Response;
  try {
    res = await fetch(ENDPOINT, { cache: 'no-store' });
  } catch {
    throw new GalleryApiError('Brak połączenia z serwerem.');
  }
  if (!res.ok) throw new GalleryApiError(`Serwer odpowiedział błędem ${res.status}.`);
  return res.json();
}

export function checkGalleryEntry(revision: number, name: string, payload: string): Promise<GalleryCheck | null> {
  return post<{ check: GalleryCheck }>({ revision, action: 'check', name, payload }).then((r) => r && r.check);
}

/** Applies one change; null when the Passphrase was asked for and the person cancelled. */
export function changeGallery(request: GalleryRequest): Promise<GalleryData | null> {
  return post<{ gallery: GalleryData }>(request).then((r) => r && r.gallery);
}

async function post<T>(request: GalleryRequest): Promise<T | null> {
  let wrong = false;
  for (;;) {
    const passphrase = loadPassphrase() ?? (await askPassphrase(wrong));
    if (passphrase === null) return null;
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${passphrase}` },
        body: JSON.stringify(request),
      });
    } catch {
      throw new GalleryApiError('Brak połączenia z serwerem.');
    }
    const data = await res.json().catch(() => null);
    if (res.status === 401) {
      // A wrong or replaced Passphrase is forgotten, and asked for again.
      forgetPassphrase();
      wrong = true;
      continue;
    }
    if (!res.ok || data === null) {
      throw new GalleryApiError(data?.error ?? `Serwer odpowiedział błędem ${res.status}.`, res.status);
    }
    savePassphrase(passphrase);
    return data as T;
  }
}

function loadPassphrase(): string | null {
  try {
    return localStorage.getItem(PASSPHRASE_KEY);
  } catch {
    return null;
  }
}

function savePassphrase(passphrase: string) {
  try {
    localStorage.setItem(PASSPHRASE_KEY, passphrase);
  } catch {
    // Without storage it is simply asked for again next time.
  }
}

function forgetPassphrase() {
  try {
    localStorage.removeItem(PASSPHRASE_KEY);
  } catch {
    // Nothing was remembered.
  }
}

/** Asks for the Passphrase in an in-page dialog; null when cancelled. */
async function askPassphrase(wrong: boolean): Promise<string | null> {
  const input = h('input', {
    type: 'password',
    class: 'input',
    autocomplete: 'current-password',
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') input.closest('dialog')?.querySelector<HTMLButtonElement>('.btn-primary')?.click();
    },
  });
  setTimeout(() => input.focus());
  const confirmed = await showDialog(
    [
      h('p', {}, 'Zmiany w galerii wymagają hasła. Zostanie zapamiętane na tym urządzeniu.'),
      wrong && h('p', { class: 'error' }, 'Nieprawidłowe hasło.'),
      h('label', { class: 'field' }, h('span', {}, 'Hasło'), input),
    ],
    [
      { label: 'Anuluj', value: false },
      { label: 'Dalej', value: true, primary: true },
    ],
    false,
  );
  return confirmed && input.value ? input.value : null;
}
