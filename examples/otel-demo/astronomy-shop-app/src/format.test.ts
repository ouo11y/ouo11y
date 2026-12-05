import { describe, expect, it } from 'vitest';

import type { SessionEvent } from './api';
import { currentEvent, duration, marksOf, offset, pathOf, summary, traceExploreUrl } from './format';

const ev = (name: string, attributes: Record<string, string> = {}, extra: Partial<SessionEvent> = {}): SessionEvent => ({
  time: 1000,
  name,
  attributes,
  ...extra,
});

describe('format', () => {
  it('formats durations and offsets', () => {
    expect(duration(950)).toBe('950 ms');
    expect(duration(4200)).toBe('4.2 s');
    expect(duration(185_000)).toBe('3 min 5 s');
    expect(duration(3_720_000)).toBe('1 h 2 min');
    expect(duration(Number.NaN)).toBe('');
    expect(offset(65_400)).toBe('+1:05.4');
    expect(offset(166)).toBe('+0:00.1');
  });

  it('takes the path of the web SDK url.full', () => {
    expect(pathOf('https://shop.example/product/OLJCESPC7Z?x=1')).toBe('/product/OLJCESPC7Z');
    expect(pathOf('/cart')).toBe('/cart');
    expect(pathOf(undefined)).toBe('');
  });

  it('summarises navigation, exceptions and web vitals in one line', () => {
    expect(summary(ev('browser.navigation', { url_full: 'https://shop.example/cart' }))).toBe('/cart');
    expect(summary(ev('navigation', { url_path: '/Home' }))).toBe('/Home');
    expect(summary(ev('exception', { exception_type: 'TypeError', exception_message: 'x is undefined' }))).toBe('TypeError: x is undefined');
    expect(summary(ev('browser.web_vital', { browser_web_vital_name: 'cls', browser_web_vital_value: '0.12', browser_web_vital_rating: 'needs-improvement' }))).toBe(
      'CLS 0.120 (needs-improvement)'
    );
    expect(summary(ev('browser.web_vital', { browser_web_vital_name: 'lcp', browser_web_vital_value: '2100' }))).toBe('LCP 2.1 s');
  });

  it('names a click target and a custom event attributes', () => {
    expect(summary(ev('browser.user_action.click', { browser_css_selector: 'div#root > header > nav > a:nth-of-type(1)' }))).toBe('nav > a:nth-of-type(1)');
    expect(summary(ev('ouo.user_action.frustration', { browser_css_selector: 'section > button', ouo_user_action_frustration_type: 'dead' }))).toBe(
      'dead click on section > button'
    );
    expect(summary(ev('add_to_cart', { product_id: 'p-1001', qty: '1', ouo_view_name: '/products/:id' }))).toBe('product_id=p-1001 qty=1');
  });

  it('marks errors, pages and taps on the scrubber', () => {
    const events = [
      ev('browser.navigation', {}, { time: 1 }),
      ev('exception', {}, { time: 2 }),
      ev('app.tap', {}, { time: 3 }),
      ev('log', {}, { time: 4, severity: 'ERROR' }),
      ev('browser.web_vital', {}, { time: 5 }),
    ];
    expect(marksOf(events)).toEqual([
      { time: 1, kind: 'page' },
      { time: 2, kind: 'error' },
      { time: 3, kind: 'tap' },
      { time: 4, kind: 'error' },
    ]);
  });

  it('finds the event the replay is at', () => {
    const events = [1, 5, 9].map((time) => ev('x', {}, { time }));
    expect(currentEvent(events, 0)).toBe(-1);
    expect(currentEvent(events, 5)).toBe(1);
    expect(currentEvent(events, 100)).toBe(2);
  });

  it('links a trace to Explore on the Tempo datasource', () => {
    const url = traceExploreUrl('tempo', 'abc123', 1000.4, 2000.2);
    expect(url.startsWith('/explore?schemaVersion=1&panes=')).toBe(true);
    const panes = JSON.parse(decodeURIComponent(url.split('panes=')[1]));
    expect(panes.t.datasource).toBe('tempo');
    expect(panes.t.queries[0]).toMatchObject({ queryType: 'traceql', query: 'abc123', datasource: { type: 'tempo', uid: 'tempo' } });
    expect(panes.t.range).toEqual({ from: '1000', to: '2001' });
  });
});
