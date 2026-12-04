import path from 'node:path';
import { defineConfig } from 'vitest/config';

const here = path.dirname(new URL(import.meta.url).pathname);

// @ouo11y/kit from libs/ouo-kit/src, as in webpack.config.mjs; its own imports resolve in
// this package (the repository root has no node_modules in this package's CI job).
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@ouo11y\/kit$/, replacement: path.join(here, '../../libs/ouo-kit/src/index.ts') },
      { find: /^@rrweb\/replay$/, replacement: path.join(here, 'node_modules/@rrweb/replay') },
    ],
    dedupe: ['react', 'react-dom', '@rrweb/replay'],
  },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
