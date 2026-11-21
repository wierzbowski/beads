import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// The Worker (worker/index.ts, configured in wrangler.jsonc) also runs under `pnpm dev`, with a local KV.
export default defineConfig({
  plugins: [cloudflare()],
});
