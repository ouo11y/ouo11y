import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const plugin = JSON.parse(readFileSync(new URL('./plugin.json', import.meta.url), 'utf8'));

describe('plugin.json', () => {
  it('is the demo app, not the MVP plugin, with a backend', () => {
    expect(plugin.id).toBe('ouo11y-demo-app');
    expect(plugin.backend).toBe(true);
    expect(plugin.executable).toBe(`gpx_${plugin.id}`);
  });

  it('has a Viewer page for each page the app routes', () => {
    const pages = plugin.includes.map((i: { path: string; role: string }) => {
      expect(i.role).toBe('Viewer');
      return i.path.replace(`/a/${plugin.id}/`, '');
    });
    expect(pages).toEqual(['sessions', 'funnels', 'health', 'vitals']);
  });
});
