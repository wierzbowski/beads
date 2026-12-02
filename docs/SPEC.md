# Beads — Specification

Vocabulary follows [GLOSSARY.md](../GLOSSARY.md). Architectural decisions are in [docs/adr/](./adr/).

## Platform

- A Cloudflare Worker with static assets at `https://beads.wierzbowski.workers.dev/`, on the free plan (ADR-0008). The Worker serves the built app, the Gallery API, Open Graph tags and Share Images; Workers KV (binding `BEADS`) holds the Gallery and the Share Images.
- Vite + TypeScript, no UI framework, `pnpm`. Vite `base` is `/`.
- Target device: Android phone (Chrome and WhatsApp's in-app browser). The Creator must also work on desktop.
- UI language: Polish only. Light theme only, neutral light-grey background.
- Plain website, not a PWA. No accounts; changing the Gallery needs the Passphrase.

### Deployment and development
- Workers Builds deploys every push to `main`: build command `pnpm test && pnpm build`, deploy command `pnpm wrangler deploy`. Failing tests block the deploy. Gallery changes need no deploy.
- `pnpm dev` runs the Worker inside the Vite dev server (`@cloudflare/vite-plugin`) with a local, simulated KV. `pnpm gallery:seed-local` loads the local KV from `scripts/gallery-seed.json` (the format Eksportuj downloads, so a fresh export can replace it). Dev never touches the real Gallery; `pnpm gallery:import` writes the same file to the real one, for the one-time import.
- The Passphrase is the Worker secret `GALLERY_PASSPHRASE` (`wrangler secret put`); locally it comes from `.dev.vars`, which is not committed.

## Routes

Routing uses paths. The Worker handles `/w`, `/g/…`, `/img/…` and `/api/…` itself; every other path gets `index.html`, and the page picks the view from the path.

- `/w?p=<payload>`: Crafting View for that pattern (Pattern Link).
- `/g/<gallery name>`: Crafting View for that Gallery entry (Gallery Link).
- `/kreator`: Creator.
- `/` or any other path: Gallery (the home page).

`#p=` links are no longer read (ADR-0008).

## Pattern Link

- Form: `https://beads.wierzbowski.workers.dev/w?p=<payload>`.
- Payload: a format version byte, followed by a body compressed with `deflate-raw` (`CompressionStream`), all encoded as base64url. The version byte stays uncompressed so a future version may change compression too. Body fields in order:
  1. width, height
  2. palette: count, then per bead colour: RGB + label (UTF-8)
  3. pattern name (UTF-8)
  4. progress (number of done rows)
  5. reading direction (left→right / right→left)
  6. bead grid: palette indices, bit-packed at `ceil(log2(paletteSize))` bits per bead, row by row
- The exact byte layout is documented in `src/core/codec.ts`.
- Decoders must accept every format version ever released (ADR-0003); the payload moved from the hash to the query string, the format did not.
- An invalid or corrupted payload shows a clear Polish error instead of a broken view, with a link to the Creator (`/kreator`).

## Gallery Link

- Form: `https://beads.wierzbowski.workers.dev/g/<gallery name>`. It carries no progress.
- The Worker looks the name up in the Gallery and puts the entry's payload into the served page, so it opens without a separate request. Once open, the address bar is replaced with the entry's Pattern Link (`history.replaceState`), so browser history and tabs keep the exact pattern being woven even if the entry is later replaced.
- An unknown name (renamed or deleted entry) opens the Gallery with the notice **Nie ma takiego wzoru w galerii**. No redirects from old names.

## Link previews

Every page carries Open Graph tags, added by the Worker to `index.html` as it is served (ADR-0009).

- Pattern Link and Gallery Link with a valid payload:
  - `og:title`: the pattern name, or **Koraliki** if it is empty.
  - `og:description`: size and colour count, e.g. `17 × 67 · 6 kolorów` (`1 kolor`, `2–4 kolory`, `5+ kolorów`, following Polish plural rules).
  - `og:image`: `https://beads.wierzbowski.workers.dev/img/<fingerprint>.png?p=<payload>`, with `og:image:width` and `og:image:height`.
  - `og:url`: the requested address.
- Every other page, and links whose payload does not decode: `og:title` **Koraliki**, `og:description` **Wzory na krosno koralikowe**, `og:image` the committed `public/og.png` (a 1200 × 630 Gallery-style render of the first 35 rows of `truskawka_6`, turned on its side, on the app background).

### Share Image
- A square PNG of about 600 × 600 px: the middle of the pattern in the Gallery tile style (rounded beads with gaps, outlined light colours) on the app background `#f4f3f1`. No text.
- A tall pattern shows its full width and as many middle rows as fill the square at the beads' proportions; a wide pattern shows its full height and its middle columns. Beads are whole pixels, so the drawing is centred with a thin margin of background.
- `/img/<fingerprint>.png?p=<payload>`: the Worker returns the image stored in KV under `img:<fingerprint>`; if there is none, it decodes the payload, checks that its fingerprint matches the path (otherwise 404), draws the PNG in plain TypeScript (no canvas in Workers), stores it, and returns it. Responses are cached as immutable, since a fingerprint always means the same image.
- Fallback, only if drawing the largest pattern (50 × 500) does not fit the free plan's 10 ms CPU limit: the browser draws the image with canvas and uploads it (`PUT /img/<fingerprint>.png`, with the Passphrase) when Udostępnij, Kopiuj link or Dodaj do galerii is used. A link with no stored image then gets the generic `og.png` in its tags.

## Same Pattern and saved state

- Fingerprint: hash of width, height, palette RGB values and the bead grid. Name, labels, progress and direction are excluded.
- Progress and reading direction are saved in `localStorage` under the fingerprint.
- On open: if `localStorage` has state for this fingerprint, it wins; otherwise the link's progress and direction are used (ADR-0002).
- Every change to progress or direction updates both `localStorage` and the address bar (`history.replaceState`), so the current URL always reflects the latest state.
- `localStorage` belongs to the site's address, so progress saved on the old GitHub Pages site does not carry over (ADR-0008).

## Gallery

### Source
- One KV value under the key `gallery` (ADR-0008): `{ "revision": <number>, "entries": [{ "name": "<gallery name>", "payload": "<payload>", "tags": ["<tag>", …] }, …] }`. Array order is the Gallery Order.
- `tags` is optional: an entry without it has no Tags, and an entry whose Tags are all removed is stored without it. Earlier exports and `scripts/gallery-seed.json` stay valid as they are.
- The gallery name is the entry's key, not the name inside the payload; size and preview are decoded from the payload.
- New entries go at the top. A corrected pattern replaces its old payload, keeping its position.
- The initial entries are imported once from the former `src/gallery.ts`; that file is then removed.

### Gallery API
- `GET /api/gallery`: the whole value. Public. Not cached by the browser, so a reload always shows the latest Gallery (KV itself may lag up to about a minute at other locations).
- `POST /api/gallery`: one change, with the Passphrase in the `Authorization: Bearer …` header and the `revision` the change is based on. Actions:
  - `check { name, payload }`: writes nothing; reports whether the name is taken, whether that entry's payload is identical, and every other gallery name holding the Same Pattern (by fingerprint).
  - `add { name, payload }`: new entry at the top, with no Tags. Rejected if the name is taken.
  - `replace { name, payload }`: swaps the entry's payload in place, keeping its Tags.
  - `rename { name, newName }`: keeps the position and the Tags. Rejected if `newName` is taken.
  - `delete { name }`.
  - `reorder { names }`: the full list of gallery names in the new order; rejected unless it is exactly the current names.
  - `tags { name, tags }`: replaces the entry's whole list of Tags (see Tagi).
- The Worker validates every gallery name (rules under Dodaj do galerii) and decodes every payload before writing. On success it bumps `revision` and returns the new value.
- Errors: wrong or missing Passphrase → 401; a `revision` other than the current one → 409, shown as **Galeria zmieniła się, odśwież**; invalid name or payload, or a taken name → 422 with a Polish message.

### Passphrase
- Asked for in an in-page dialog (never the browser's own prompt) the first time a change is attempted on a device, then remembered in `localStorage`.
- A 401 forgets the remembered Passphrase and asks again, saying **Nieprawidłowe hasło.** Cancelling abandons the change.
- The Worker compares it in constant time.

### Layout
- Search field at the top: filters by gallery name, case- and diacritic-insensitive substring (`zolw` finds `Żółw`), updated as you type.
- Order picker beside it: **Kolejność galerii** (default) or **Alfabetycznie** (Polish alphabetical order, numbers by value, so `wzór_2` comes before `wzór_10`). Search and order are kept when coming Back to the Gallery.
- Tag chips under them (see Tagi), when any entry has a Tag.
- Grid of tiles: 2 columns on a phone, as many as fit on wider screens.
- Each tile:
  - Preview drawn live from the decoded pattern, scaled to fit a fixed-height box and centred, so tall and wide patterns line up.
  - Gallery name.
  - Size, e.g. `17 × 67`.
  - Its Tags as small muted text, comma-separated, if it has any.
  - Progress saved on this device, if any: `done / total` with a thin bar, or **Ukończony** when finished. Nothing for patterns never started.
- Each tile is a link to its Gallery Link (`/g/<gallery name>`), opened as a normal navigation, so Back returns to the Gallery and long-pressing a tile copies a Gallery Link. Saved progress still wins (ADR-0002).
- Footer: a small, unobtrusive **Kreator** link.

### Edytuj galerię
- A small **Edytuj** button in the header enters edit mode; **Gotowe** leaves it. The Passphrase is asked for on the first change, not on entering.
- Edit mode always shows the whole Gallery in Gallery Order: search, the order picker and the tag chips are hidden while it is on.
- Each tile gets:
  - a drag handle (⠿) to move it, by touch or mouse; while dragging, the other tiles make room, and dropping saves the new order;
  - **↑** / **↓** buttons moving it one place, as a fallback to dragging;
  - its Tags as small muted text, if it has any;
  - **Zmień nazwę**: an inline name field with the same conversion and rules as Dodaj do galerii; a taken name is refused;
  - **Tagi**: an inline tag editor (see Tagi);
  - **Usuń**: asks **Usunąć `name`?** with **Usuń** / **Anuluj** inside the tile, never in a browser dialog.
- Every change is saved straight away (one `POST /api/gallery`); the Gallery dims while saving, and a failure puts it back as it was and shows the error. If the Gallery changed on another device meanwhile, the current Gallery is loaded and shown with **Galeria zmieniła się w międzyczasie. Sprawdź ją i spróbuj ponownie.**
- **Eksportuj** downloads the whole Gallery as `galeria-<YYYY-MM-DD>.json` (the KV value as is, Tags included), as a backup.

### Tagi
- Tags belong to the gallery entry, not to the pattern: they are not in the payload, and the Crafting View, Gallery Links and Open Graph tags never show them.
- There is no separate list of Tags to manage: the Gallery's Tags are whatever its entries have, so a Tag disappears once no entry has it. Renaming a Tag means re-tagging its entries.
- Form: free text, Polish letters and spaces allowed. The Worker trims each Tag, collapses runs of spaces, lower-cases it (`pl` locale), drops empty ones and duplicates, and stores a Tag that differs from an existing one only in case or diacritics (`zwierzeta` vs `zwierzęta`) under the existing spelling.
- Limits: at most 30 characters per Tag and 10 Tags per entry; more → 422 with a Polish message.
- Reserved: **Wszystkie** and **Nieotagowane** (in any case or diacritics) are the filter's own chips and can't be Tags; the Worker refuses them with 422 **„`tag`” nie może być tagiem.**, and the tag editor shows the same message and disables **+** and **Zapisz** while one is typed.
- Filter chips (outside edit mode): a wrapping row under the search field, **Wszystkie (`n`)** first, then **Nieotagowane (`n`)** when some entries have no Tags, then every Tag in Polish alphabetical order (as Alfabetycznie), each with its count, e.g. **retro (5)**. The selected chip is highlighted; Wszystkie is selected by default.
  - Counts are of entries whose payload decodes (those shown as tiles), and do not change with the search.
  - One chip at a time; tapping a chip selects it. A tile is shown when it has the selected Tag (with Nieotagowane: when it has no Tags) and matches the search.
  - The selected Tag is kept when coming Back to the Gallery, like search and order (in memory, not in the address).
  - If the selected Tag no longer exists (or Nieotagowane is selected and every entry now has Tags), Wszystkie is selected. With no Tags in the Gallery at all, the row is hidden.
- Tag editor (edit mode, **Tagi** on a tile): the entry's Tags as chips with ×, and a field suggesting other entries' Tags as you type; Enter or **+** adds the typed Tag. **Zapisz** saves the whole list in one `tags` change, including a Tag still typed in the field; **Anuluj** (or Escape) drops the edits. Dodaj do galerii sets no Tags.
- Tiles show their Tags both in and outside edit mode.

### Edge cases
- While loading: **Wczytywanie galerii…**
- Loading failed: **Nie udało się wczytać galerii** with **Spróbuj ponownie**.
- Empty list: **Brak wzorów w galerii.**
- No search matches (with the selected Tag): **Nie znaleziono wzorów.**
- Opened from an unknown Gallery Link: **Nie ma takiego wzoru w galerii** above the tiles.

## Creator

- Reached at `/kreator`. The header has a **Galeria** link back to the Gallery.

### Input
- Two buttons side by side, **Wzór z pikseli** (Pixel Import) and **Import z obrazka** (Image Import), each opening a file picker.
- Under them, two secondary buttons, **Wzór z pikseli ze schowka** and **Import z obrazka ze schowka**, doing the same with the first image in the clipboard (`navigator.clipboard.read()`), named `schowek`. Firefox may first show its own **Wklej** prompt. Refused with a Polish message when:
  - the browser can't read the clipboard: **Ta przeglądarka nie pozwala odczytać obrazka ze schowka.**
  - access is denied or the prompt dismissed: **Brak dostępu do schowka.**
  - the clipboard holds no image: **W schowku nie ma obrazka. Skopiuj obrazek i spróbuj ponownie.**
- Below them, a field for a pasted Pattern Link to edit an existing pattern.
- All of them lead into the same editor (Colour Reduction, Editing, Output below).
- Any number of colours is accepted; Colour Reduction brings it to at most 32 (see below).
- A result that fits only sideways (e.g. 67 × 17) is loaded so it can be rotated. Sharing stays disabled until the pattern is at most 50 wide and 500 tall.
- Palette is ordered from the most used colour.
- Row 1 is the bottom row of the image (of the crop, for Image Import).

### Pixel Import
- A PNG file. Each pixel becomes one bead, using exact colours. One image row is one pattern row.
- Rejected with a Polish message:
  - any transparent (non-opaque) pixel
  - an image that doesn't fit 50 × 500 in either orientation

### Image Import
- Any image the browser can decode (PNG, JPEG, WebP, HEIC where supported), of any size. Transparent pixels are blended onto white.
- Images over 4000 px on the longer side are downscaled internally on load. Scale, crop and nudge values are still shown and entered in the original image's pixels.
- The 50 × 500 limit applies to the resulting pattern only, as for Pixel Import.

#### Skala section
Shown above the editor, only for Image Import.
- **Photo view**: the source image with the crop rectangle and the block grid drawn over it. Own pan and zoom, as in the pattern viewer.
  - Dragging a crop corner or edge handle resizes the crop; dragging inside the crop moves it (with the grid); dragging outside pans; pinch or mouse wheel zooms.
  - Two fingers or the right mouse button always pan. While the crop covers the whole image, dragging inside it pans too, since the crop cannot move.
  - Handles keep a constant on-screen size at any zoom.
  - Nudge buttons move the crop by ±1 px for fine alignment. The arrow keys do the same unless a form field (which uses them itself) has focus.
  - By default the crop covers the whole image.
- **Scale**: two sliders, X and Y, each with a number field for an exact value.
  - Fractional, from 1 up to the crop's side (one bead across). The sliders and the number fields' arrow keys move in steps of 0.05; a typed value keeps 0.01 (e.g. 9.12). The sliders are logarithmic, so small scales stay precise on a large photo.
  - Locked together by default with a 🔗 toggle: moving either moves both. Unlocking keeps the current values. Re-locking sets Y to X.
  - Shift + ←/→ shrinks/grows the X scale and Shift + ↑/↓ the Y scale by a 0.05 step, unlocking the scales first (unless a form field has focus).
  - Default: the smallest locked scale at which the result fits 50 × 500 in some orientation.
- Result size shown live, e.g. `11 × 67 koralików`, in red while over the limits even rotated. The editor is then hidden until the scale is raised, which also keeps tiny scales on a large photo from building a huge pattern.
- On a phone the section is stacked: photo view (about half the screen height), sliders and result size, nudge buttons; the pattern preview follows in the editor. On desktop the photo view and the pattern preview sit side by side.

#### Blocks
- The crop's top-left corner is the grid origin. The pattern is `floor(crop width / X scale)` × `floor(crop height / Y scale)` beads.
- A strip at the right or bottom narrower than a full block is left out, and shown dimmed in the photo view.
- Each bead's colour is the average of the middle 80% of its block on each axis (64% of its area, leaving out a 10% margin on every side), always at least the one pixel nearest the block's centre. Pixels only partly inside that area count in proportion. Averaging is done in linear light, not raw sRGB.
- The resulting colours go through Colour Reduction like any imported image, including the automatic near-identical cleanup. **Liczba kolorów** defaults to the maximum, as for Pixel Import.

#### Live update
- While a scale slider or the crop is being dragged, the grid overlay and the pattern preview update at most once per animation frame. Both keep their pan and zoom.
- Colour Reduction and the palette list recalculate when the drag ends.
- A scale or crop change rebuilds the pattern: the colour count resets to the default, manual edits are lost (ADR-0006), labels carry over only for exact colour matches, and rotation, flips and the pattern name are kept.

### Colour Reduction
- Colour similarity is measured perceptually (CIELAB distance), not in raw RGB.
- On image import, near-identical shades (indistinguishable by eye) are merged automatically.
- **Liczba kolorów** slider: from 2 (or 1 for a single-colour image) up to the colours left after that cleanup, capped at 32. It defaults to the maximum.
- Each step merges the pair of colours with the lowest cost, where cost grows with colour distance and with the number of beads that would change. Rare stray colours (e.g. anti-aliasing) go before large, deliberate ones.
- The more-used colour of a merged pair survives, so every bead colour is one of the colours before reduction (no averaging between them) until it is adjusted by hand.
- While the slider is dragged, the preview, the palette list and the colour count update live, at most once per animation frame. The preview keeps its pan and zoom.
- The slider always recalculates from the full set of image colours, keeping any rotation/flip. Labels stay attached to colours that survive (matched by exact colour). Manual edits are lost (ADR-0006).
- A pattern loaded from a link skips the automatic cleanup, so it opens unchanged. The slider can still reduce it.

### Editing
- Preview of the pattern drawn as beads.
- Palette list: swatch, bead count, editable label. Labels are pre-filled with an automatic Polish colour name (nearest common colour).
- Merge: fold a bead colour into another one. Its beads take the target colour, and it leaves the palette.
- Rotate 90° and flip horizontal/vertical.
- Pattern name field.

#### Selected colour and painting
- Clicking a palette row or its swatch selects that bead colour; the row is highlighted. Clicking the selected row outside its swatch, or pressing Esc, deselects. Clicks in a row's label field or merge picker never change the selection.
- While a colour is selected, tapping (not dragging) a bead in the preview paints it with that colour. Dragging still pans and the wheel still zooms. The preview shows a crosshair cursor. Tapping a bead that already has the selected colour does nothing.
- A colour painted down to zero beads stays in the palette list, dimmed with `× 0`, so the list doesn't jump; it is left out of the link. The Creator shows no colour letters, so this never shows a letter that differs from the Crafting View.
- Palette order is set when the pattern is built (most used first) and does not change during manual edits, even when counts do.
- The selection is cleared by a rebuild, or when the selected colour is merged into another one. It stays when the colour is painted down to zero or adjusted.

#### Colour adjustment
- Clicking the swatch of the already selected colour opens the **adjust dialog**: old and new colour side by side, and sliders **Jasność**, **Odcień** and **Nasycenie**.
- The sliders work in a perceptual colour space (the CIELAB family used by Colour Reduction), so lightness changes don't shift the hue.
- The preview shows the adjusted colour live while the dialog is open.
- **Anuluj** (or Esc) closes without changes; **Przywróć** sets the sliders back to the colour as generated by the last build, undoing all earlier adjustments of it; **Zastosuj** applies. The colour stays selected afterwards.
- The label is kept as it is.
- If the adjusted colour exactly matches another palette colour (including one with zero beads), **Zastosuj** offers to merge into it instead (**Ten kolor jest już w palecie jako „…” — połączyć?**). Confirming is an ordinary merge: the other colour and its label survive. Cancelling returns to the dialog. Colours that are merely close are allowed.

#### Manual edits and undo
- Manual edits are merges, colour adjustments and painted beads. Label and pattern name changes are not: they are not undone by Cofnij and survive a rebuild as before (labels by exact colour).
- **Cofnij** (and Ctrl+Z when no text field is focused) undoes the last manual edit, one at a time. Disabled when there is nothing to undo.
- Rotating or flipping clears the undo history; the edits themselves stay in the pattern.
- A rebuild (colour count, scale or crop) discards manual edits and the undo history (ADR-0006). When there are manual edits, starting to change one of those controls (dragging the **Liczba kolorów** or scale sliders, resizing or moving the crop, a nudge button, re-locking 🔗 when X and Y differ) first asks; a scale number field asks when its new value is committed. Panning or zooming the photo view does not ask. The question is **Zmiana usunie ręczne poprawki. Kontynuować?**; Anuluj puts the control back.

### Output
- **Udostępnij**: `navigator.share` with the link only; the messaging app builds the preview from the link's Open Graph tags (ADR-0009).
  - Title: the pattern name. Text: `Wzór: <name>`, a newline, then the link. No `url` field, so the text arrives the same in every app.
  - Where `navigator.share` is unavailable or fails other than by cancelling, it falls back to copying.
- **Kopiuj link**: copies to the clipboard.
- Udostępnij and Kopiuj link always give a Pattern Link, never a Gallery Link (in the Crafting View too).
- **Pobierz PNG**: downloads the pattern as currently shown (after rotate/flip and manual edits) as a PNG with one pixel per bead, e.g. 10 × 100 beads → 10 × 100 px, named after the pattern. Available even when the pattern is over the link limits.
- Links generated by the Creator have progress 0 and left→right direction.

#### Dodaj do galerii
Available on the deployed site (ADR-0008). Disabled until there is a link, like the other buttons.
- Clicking it shows a gallery name field in the share card, prefilled from the pattern name.
- The field converts as you type: lowercase, Polish letters replaced by their base letter (`ą` → `a`, `ł` → `l`, `ż` → `z`, …), spaces and hyphens → `_`, any other character dropped. The result must match `a–z`, `0–9` and `_`, starting with a letter; confirm stays disabled until it does.
- On confirm, the Passphrase is asked for if this device has none, then the Worker is asked to `check` the name and payload against the current Gallery:
  - **New name**: added at the top of the Gallery straight away.
  - **Name taken, different payload**: the button becomes **Zastąp**; confirming replaces that entry's payload, keeping its position.
  - **Name taken, identical payload**: writes nothing and says **`name` jest już w galerii**.
  - **Same Pattern under other names**: warns **Ten wzór jest już w galerii jako `name`**, listing every such name; the button becomes **Dodaj mimo to**.
- The page is not reloaded after the write, so the Creator keeps its state.
- Success shows **Dodano „`name`” do galerii.** (or **Zastąpiono „`name`” w galerii.**).
- If the Gallery changed between the check and the write, nothing is written and the share card says **Galeria zmieniła się w międzyczasie. Kliknij „Dodaj” ponownie.**, which checks again.
- Any other failure (network error, invalid name) shows the error in the share card; nothing is written.

## Crafting View

### Layout
- Header: a **‹ Galeria** link in the top-left corner, then the pattern name (from the link).
- Pattern viewer fills the top part of the screen.
- A fixed bottom panel holds the progress bar, the row hint and the controls, within thumb reach.

### Pattern viewer
- Aligned loom grid (no offset). Beads are rounded rectangles, slightly taller than wide (Delica-like). White and very light beads get a thin outline.
- Own pinch-zoom and drag-to-pan (mouse wheel zooms on desktop). Native page zoom does not zoom the controls.
- Initially fills the screen width, with beads capped at a comfortable size on wide screens.
- Done rows are dimmed, and the current row is outlined. Row numbers run along the side.
- Auto-scrolls to keep the current row in view after it changes.
- A small arrow on the current row shows the reading direction.
- Tapping a row asks for confirmation, then sets progress so that row becomes the current row.

### Colour letters
- Each bead colour gets a letter from its palette position, in spreadsheet-column style: A–Z, then AA, AB, … (with at most 32 colours, the last is AF).
- Palette order is stored in the link, so a pattern's letters never change while weaving it. Merging colours in the Creator can shift the letters of later colours.
- Letters are not stored in the link; they always follow from the palette order.

### Progress bar
- Shows `done / total` rows and a percentage with one decimal, e.g. `12 / 67 · 17,9%` (Polish decimal comma).

### Row hint
- `Rząd N / total (liczba kolumn: W)` for the current row, where W is the pattern width.
- Ordered runs as chips: swatch + count + colour letter + label in brackets, in the reading direction, e.g. `3× A (jasnoróżowy)`.
- Below it, a smaller greyed preview of the next row's hint (if any), unless hidden from the ⋯ menu.

### Controls
- **Następny rządek**: marks the current row done.
  - A second tap within 600 ms is ignored.
  - Each accepted tap vibrates briefly (`navigator.vibrate`, if available).
- **Cofnij**: moves progress back one row. Disabled at 0.
- **⋯ menu**:
  - **Kierunek czytania**: toggles left→right / right→left for this pattern.
  - **Pokaż / Ukryj podgląd następnego rzędu**: toggles the next-row preview. Device-wide preference saved in `localStorage` (shown by default); not part of the link.
  - **Podsumowanie kolorów**: per bead colour (swatch, colour letter, label), beads needed in total and beads remaining.
  - **Resetuj postęp**: sets progress to 0 after confirmation.

### Completion
- When the last row is marked done, show a celebration/summary. Cofnij still works afterwards.

### Screen
- Keep the screen awake with the Wake Lock API while the Crafting View is visible. Re-acquire the lock after the page becomes visible again. Fail silently if unsupported.

## Testing

Vitest unit tests for the logic:
- encode/decode round-trip, including version handling and invalid input
- fingerprint stability: unaffected by labels, name, progress and direction; changed by any grid or colour change
- run computation and row hint ordering for both reading directions
- colour letters: A–Z, then AA onwards
- merge, rotate and flip
- painting a bead, colour adjustment (lightness keeps hue, exact-match detection), unused colours left out of the link, undo
- colour reduction: near-duplicate cleanup, rare colours merged first, exact surviving colours, slider bounds, label carry-over
- PNG validation: transparency and size limits
- Image Import blocks: whole and fractional scales (X and Y), dropped partial blocks, middle 80% sample area, minimum one-pixel sample, linear-light averaging, transparency blended onto white
- Image Import scale rules: default scale, slider bounds, lock and re-lock
- progress rules: done, undo, jump, reset, bounds, and `localStorage` vs link precedence
- gallery name conversion and rules
- Gallery changes: check, add, replace, rename, delete, reorder, tags; taken names, identical payloads, Same Pattern under other names, undecodable payloads, stale revision; Tags kept by replace and rename
- Tags: trimming, lower-casing, empty and duplicate Tags dropped, an existing spelling reused for a case- or diacritic-only difference, length and count limits, reserved names refused, an entry with no Tags stored without `tags`, entries without `tags` read as having none
- Tag chips: alphabetical order, counts leaving out undecodable entries, filtering combined with the search
- Passphrase check: missing, wrong, right
- Gallery Link resolution: known and unknown names
- Open Graph tags: Pattern Link, Gallery Link, invalid payload, other pages; Polish colour-count plurals
- Share Image: square crop of tall, wide and small patterns; a valid PNG; fingerprint mismatch refused; CPU time for a 50 × 500 pattern measured
- Gallery search: case- and diacritic-insensitive name matching
- Gallery alphabetical order: Polish letters in place, numbers by value

UI, drag and drop, and WhatsApp previews are verified by hand on an Android phone.
