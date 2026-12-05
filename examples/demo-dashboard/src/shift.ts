// The fixtures are written once (scripts/fixtures.ts) with real epoch-millisecond times and the
// moment they were written as `generatedAt`. Read back, every time within 400 days before (or two
// days after) that moment moves by the same amount, so the demo always looks like the last hours.
// No other number in the fixtures comes near an epoch time, so the rule cannot touch a count.
// A time inside text is a token, {{day:<epoch ms>}} (core.ts T), moved the same way and formatted.
import { FORMATS } from './model/core';

const BEFORE = 400 * 86_400_000;
const AFTER = 2 * 86_400_000;

export function shiftTimes<T>(fixture: T & { generatedAt: number }, now = Date.now()): T {
  const anchor = fixture.generatedAt;
  const d = Math.floor((now - anchor) / 60_000) * 60_000;
  const lo = anchor - BEFORE;
  const hi = anchor + AFTER;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'number') return v >= lo && v <= hi ? v + d : v;
    if (typeof v === 'string' && v.includes('{{'))
      return v.replace(/\{\{(\w+):(\d+)\}\}/g, (_m, f: string, t: string) => (FORMATS[f as keyof typeof FORMATS] ?? String)(Number(t) + d));
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  return walk(fixture) as T;
}
