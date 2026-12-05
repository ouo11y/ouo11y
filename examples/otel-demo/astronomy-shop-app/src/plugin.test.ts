import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const app = read('./plugin.json');
const ds = read('./datasource/plugin.json');

describe('plugin.json', () => {
  it('is the Astronomy Shop app, frontend only, with the datasource nested', () => {
    expect(app.id).toBe('astronomy-shop-app');
    expect(app.backend).toBeUndefined();
    expect(app.includes.filter((i: { type: string }) => i.type === 'datasource')).toEqual([{ type: 'datasource', name: ds.name }]);
  });

  it('has a Viewer page for each page the app routes, Overview first', () => {
    const pages = app.includes
      .filter((i: { type: string }) => i.type === 'page')
      .map((i: { path: string; role: string }) => {
        expect(i.role).toBe('Viewer');
        return i.path.replace(`/a/${app.id}/`, '');
      });
    expect(pages).toEqual(['overview', 'flows', 'sessions', 'funnels', 'health', 'vitals']);
  });

  it('puts the backend in the datasource', () => {
    expect(ds.id).toBe('astronomy-shop-datasource');
    expect(ds.backend).toBe(true);
    expect(ds.executable).toBe(`gpx_${ds.id}`);
  });

  it('has logos that resolve where Grafana serves each plugin', () => {
    // Grafana serves a nested plugin's files under its own id (public/plugins/<ds id>/), so
    // its logo is copied into dist/datasource/img and a ../ path would 404.
    const webpack = readFileSync(new URL('../webpack.config.mjs', import.meta.url), 'utf8');
    readFileSync(new URL('./img/logo.svg', import.meta.url));
    for (const p of [app, ds]) {
      expect(p.info.logos).toEqual({ small: 'img/logo.svg', large: 'img/logo.svg' });
    }
    expect(webpack).toContain("{ from: 'src/img', to: 'img' }");
    expect(webpack).toContain("{ from: 'src/img', to: 'datasource/img' }");
  });
});
