import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

// Two Grafana plugins from one package: the app (dist/) and its nested datasource
// (dist/datasource/, `vite build --mode datasource`). Grafana loads a plugin's module.js as an
// AMD module and gives it React, react-router and @grafana/* itself, so those stay external.
// The JSON fixtures are copied into the app as dist/fixtures/, where the datasource and the
// session page fetch the large ones (replays, logs, traces) at run time.

const EXTERNAL = [
  'react',
  'react-dom',
  'react-router',
  'react-router-dom',
  'rxjs',
  '@emotion/css',
  '@emotion/react',
  '@grafana/data',
  '@grafana/runtime',
  '@grafana/ui',
];

const root = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Grafana loads module.js only, so the CSS goes into it as a <style> tag.
function cssIntoJs(): Plugin {
  return {
    name: 'css-into-js',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opts, bundle) {
      let css = '';
      for (const [name, f] of Object.entries(bundle)) {
        if (f.type === 'asset' && name.endsWith('.css')) {
          css += String(f.source);
          delete bundle[name];
        }
      }
      if (!css) return;
      for (const f of Object.values(bundle)) {
        if (f.type === 'chunk' && f.isEntry) {
          f.code = `(function(){if(typeof document==='undefined')return;var s=document.createElement('style');s.dataset.plugin='ouo11y-tendlo-app';s.textContent=${JSON.stringify(css)};document.head.appendChild(s);})();\n${f.code}`;
        }
      }
    },
  };
}

// Stamps the build into a plugin's version: Grafana loads module.js with ?_cache=<version>, so a
// browser would keep an older build of the same version. The app also gets the fixtures.
function stampBuild(dir: string, fixtures: boolean): Plugin {
  return {
    name: 'stamp-build',
    apply: 'build',
    closeBundle() {
      if (fixtures) cpSync(root('./fixtures'), root('./dist/fixtures'), { recursive: true });
      const p = root(`${dir}/plugin.json`);
      const json = JSON.parse(readFileSync(p, 'utf8'));
      json.info.version = `${json.info.version}+${Date.now().toString(36)}`;
      writeFileSync(p, JSON.stringify(json, null, 2) + '\n');
    },
  };
}

export default defineConfig(({ mode }) => {
  const ds = mode === 'datasource';
  return {
    resolve: {
      alias: { '@ouo11y/kit': root('../../libs/ouo-kit/src/index.ts') },
    },
    esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    publicDir: ds ? 'static/datasource' : 'static/app',
    build: {
      outDir: ds ? 'dist/datasource' : 'dist',
      emptyOutDir: !ds,
      sourcemap: false,
      target: 'es2022',
      chunkSizeWarningLimit: 4000,
      cssCodeSplit: false,
      rollupOptions: {
        input: ds ? 'src/datasource/module.ts' : 'src/module.tsx',
        // Vite's app builds drop the entry's exports; Grafana reads `plugin` from them.
        preserveEntrySignatures: 'exports-only',
        external: (id) => EXTERNAL.some((e) => id === e || id.startsWith(e + '/')),
        output: { format: 'amd', entryFileNames: 'module.js', inlineDynamicImports: true },
      },
    },
    plugins: ds ? [stampBuild('./dist/datasource', false)] : [cssIntoJs(), stampBuild('./dist', true)],
  };
});
