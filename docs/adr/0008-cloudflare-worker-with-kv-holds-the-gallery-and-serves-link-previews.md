# A Cloudflare Worker with KV holds the gallery and serves link previews

_Supersedes ADR-0001, ADR-0004 and ADR-0005 (2026-11-21)._

Adding to the gallery needed the repo checked out, the dev server running, a commit and a push, so it could never be done from the phone; and because the pattern lived in the `#hash`, messaging apps could never show a per-pattern preview. The app moves from GitHub Pages to a Cloudflare Worker with static assets at `beads.wierzbowski.workers.dev`, on the free plan. The gallery is one Workers KV value, changed from within the app behind a shared passphrase, and pattern links carry their payload in the URL (`/w?p=…`) where the Worker can read it. Gallery entries also get their own address, `/g/<gallery name>`.

## Considered Options

- **Short stored IDs for every shared link** (`/w/k3f9x`): short links, but every Udostępnij would write to the server, so sharing (including sending back progress) would need the passphrase.
- **Cloudflare Access** for gallery writes: no secret in the browser, but on a `workers.dev` address its switch protects the whole Worker (public reading included), and it answers a background `fetch()` with a login redirect the page cannot follow.
- **GitHub API with a token from the deployed site**: rejected again (see ADR-0005) — the token can do anything to the repo, and publishing would still wait for a build.
- **One KV key per gallery entry**, or **D1**: per-entry writes avoid a whole-list rewrite, but reordering becomes many writes and loading many reads; D1 brings a schema for a list of a few dozen names. R2 is not needed and asks for a payment method.

## Consequences

- The gallery is an ordered list of gallery names and payloads plus a revision number. A save based on an older revision is rejected ("Galeria zmieniła się, odśwież") instead of silently overwriting the other person's change.
- The gallery is no longer in git: there is no review step and no history. An **Eksportuj** JSON download is the backup, and the 21 entries from `src/gallery.ts` are imported once; that file and `src/galleryDevPlugin.ts` are removed.
- Reading stays public; adding, replacing, renaming, deleting and reordering need the passphrase, a Worker secret remembered on each device. The Worker, not the page, checks for taken gallery names and the Same Pattern under another name.
- Renamed or deleted gallery entries leave no redirect: their old `/g/<name>` opens the Gallery with **Nie ma takiego wzoru w galerii**.
- `#p=` links are no longer read; the GitHub Pages site is switched off after the move. Device-saved progress (ADR-0002) is tied to the old address and does not carry over.
- Deploys use Workers Builds connected to the repo, with `pnpm test` in the build command so failing tests block a deploy. Gallery changes need no deploy at all.
- `pnpm dev` runs the Worker inside Vite with a local KV seeded from an export; dev never touches the real gallery.
- Free plan limits that matter: 100,000 Worker requests and 1,000 KV writes per day, and 10 ms of CPU per request (see ADR-0009).
