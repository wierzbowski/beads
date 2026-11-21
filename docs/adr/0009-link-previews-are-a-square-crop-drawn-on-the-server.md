# Link previews are a square crop drawn on the server

_Supersedes ADR-0007 (2026-11-21)._

With the payload in the URL (ADR-0008), each pattern link gets its own `og:image`, so Udostępnij shares only the link and no longer attaches an image. The Share Image is the middle square of the pattern (full width, as many middle rows as it is wide; middle columns for a wide pattern), drawn as beads at about 600 × 600. The Worker draws it on first request and keeps it in KV under the pattern's fingerprint, so links that differ only in progress, name or reading direction share one image. The `og:image` URL carries both fingerprint and payload (`/img/<fingerprint>.png?p=…`), so a missing image can always be drawn again. The name goes in `og:title` and the size and colour count in `og:description`.

## Considered Options

- **The whole pattern fitted into a 1200 × 630 card**: nothing hidden, but tall patterns (17 × 67) become a thin column in a wide card.
- **A 1.91:1 crop**: fills the usual card shape, but leaves only about 9 rows of a 17-bead-wide pattern, and messaging apps often show a small square anyway.
- **The browser draws and uploads the image**: has canvas and the Gallery tile style for free, but links nobody uploaded an image for would get no preview.
- **Text in the image**: would need a font bundled into the Worker; the card text already shows the name.

## Consequences

- Workers have no canvas, so the bead drawing and PNG encoding are written in plain TypeScript. Whether the largest pattern (50 × 500) fits the free plan's 10 ms CPU limit is checked first; if it does not, the browser draws the image and uploads it, with the passphrase, on Udostępnij, Kopiuj link and Dodaj do galerii, and links without an image show the generic `og.png` card.
- Replacing a gallery entry changes its fingerprint, so `/g/<name>` points to a new image URL and messaging apps' cached previews of the old image don't get in the way.
- The square crop is a first try; changing the shape later only means clearing the stored images.
