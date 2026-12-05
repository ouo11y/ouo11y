// Shared pieces of the synthetic data. Tendlo is fictional: a home-help marketplace whose helpers
// visit clients, get each visit signed, close the month, and are paid from the clients' budget
// hours. Every name, number, id and session here is generated.

export const COMPANY = 'Tendlo';
export const DOMAIN = 'tendlo.example';
export const TZ = 'Europe/Berlin';

/** "Now" for the whole demo: the page's load time, rounded to the minute, so times look fresh. */
export const NOW = Math.floor(Date.now() / 60_000) * 60_000;
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/** A small seeded generator (mulberry32): the same data on every load. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
    hex: (n: number) => Array.from({ length: n }, () => Math.floor(next() * 16).toString(16)).join(''),
  };
}

const dt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, ...o });
const fDayTime = dt({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fDayHm = dt({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const fDay = dt({ day: 'numeric', month: 'short' });
const fMonth = dt({ month: 'long' });
const fHms = dt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** "5 Dec, 21:03:45" */
export const dayTime = (ms: number) => fDayTime.format(ms).replace(' at', ',');
/** "5 Dec, 21:03" */
export const dayHm = (ms: number) => fDayHm.format(ms).replace(' at', ',');
export const day = (ms: number) => fDay.format(ms);
export const month = (ms: number) => fMonth.format(ms);
export const hms = (ms: number) => fHms.format(ms);

/** m:ss */
export const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const n0 = (v: number) => v.toLocaleString('en-US');
export const pct = (v: number, d = 1) => `${v.toFixed(d)} %`;
export const ago = (ms: number) => {
  const m = Math.round((NOW - ms) / MIN);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};

/** The month close: the last day of this month. */
export const monthEnd = (() => {
  const d = new Date(NOW);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getTime();
})();
export const daysToClose = Math.max(0, Math.ceil((monthEnd - NOW) / DAY));
export const lastMonth = (() => {
  const d = new Date(NOW);
  return new Date(d.getFullYear(), d.getMonth() - 1, 15).getTime();
})();
export const thisMonth = NOW;

export const RELEASE = { helper: '2.14.3', helperBuild: 412, android: '2.14.3', androidBuild: 188, admin: '2026.12.1' };
