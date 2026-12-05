// Formatting shared by the Backend pages (Endpoints, Database, Redis, Infrastructure).
import { TZ } from '../synthetic/core';

export const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)} s` : `${Math.round(v)} ms`);
export const us = (v: number) => (v >= 1000 ? ms(v / 1000) : `${Math.round(v)} µs`);
export const secs = (v: number) => (v >= 100 ? `${Math.round(v).toLocaleString('en-US')} s` : `${v.toFixed(1)} s`);

export function bytes(v: number | null | undefined) {
  if (v == null) return '–';
  if (v < 1024) return `${Math.round(v)} B`;
  const u = ['KiB', 'MiB', 'GiB', 'TiB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < u.length - 1) {
    x /= 1024;
    i++;
  }
  return `${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)} ${u[i]}`;
}
export const KB = 1024;
export const MB = 1024 * KB;
export const GB = 1024 * MB;

/** A share of a total, as the app writes it: "< 0.1 %" for a sliver, "0 %" for none. */
export function share(n: number, of: number, d = 1) {
  if (!of || !n) return '0 %';
  const p = (n / of) * 100;
  if (p < 0.1) return '< 0.1 %';
  return `${p >= 10 ? p.toFixed(0) : p.toFixed(d)} %`;
}

export const rate = (v: number) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2));

const hm = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const wd = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric' });
const dmy = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
/** "14:00" */
export const hhmm = (t: number) => hm.format(t);
/** "Tue 1" */
export const weekday = (t: number) => wd.format(t);
/** "9 Feb 2027" */
export const date = (t: number) => dmy.format(t);
