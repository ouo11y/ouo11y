// Shared pieces of the app's data. Tendlo is fictional: a home-help marketplace whose helpers
// visit clients, get each visit signed, close the month, and are paid from the clients' budget
// hours. Every name, number, id and session is synthetic, read from fixtures/*.json.

export const COMPANY = 'Tendlo';
export const DOMAIN = 'tendlo.example';
export const TZ = 'Europe/Berlin';

/** "Now" for the whole demo: the page's load time, rounded to the minute. The fixtures move to it (shift.ts). */
export const NOW = Math.floor(Date.now() / 60_000) * 60_000;
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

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

/**
 * A time inside a fixture's text ("exported 4 Dec"). A generator writes the token; reading the
 * fixture (shift.ts) moves its time with every other time and formats it.
 */
export const FORMATS = { day, dayHm, dayTime, month, hms } as const;
export const T = Object.fromEntries(Object.keys(FORMATS).map((f) => [f, (ms: number) => `{{${f}:${ms}}}`])) as Record<keyof typeof FORMATS, (ms: number) => string>;
