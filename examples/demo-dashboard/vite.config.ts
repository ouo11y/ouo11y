import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// A static site: relative asset paths and hash routes, so dist/ works under any path of the website.
// The replay player is @ouo11y/kit from this repository's source (libs/ouo-kit), the same player a
// client's plugin uses.
export default defineConfig({
  base: './',
  resolve: {
    alias: { '@ouo11y/kit': fileURLToPath(new URL('../../libs/ouo-kit/src/index.ts', import.meta.url)) },
  },
  esbuild: { jsx: 'automatic' },
  server: { port: 5181 },
});
