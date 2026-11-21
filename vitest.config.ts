import { defineConfig } from 'vitest/config';

// Kept apart from vite.config.ts so unit tests don't start the Worker runtime.
export default defineConfig({
  test: {
    environment: 'node',
  },
});
