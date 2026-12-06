// The 21 business alerts, from fixtures/alerts.json (scripts/generate/alerts.ts): outcomes of the
// money chain that should exist but do not. The Overview, Flows, Features and Business alerts
// pages all read this one list. Numbered in money-chain order (F1 first), as the app numbers them.
import fx from '../../fixtures/alerts.json';
import { shiftTimes } from '../shift';
import { DAY, NOW, day } from './core';

export type AlertState = 'firing' | 'watch' | 'ok';
/** What one affected row is: decides the columns of "Who is affected". */
export type AffectedKind = 'visit' | 'month' | 'client' | 'helper' | 'invoice' | 'request' | 'letter';
export type Owner = 'Backend' | 'Billing' | 'Helper support' | 'Matching ops' | 'Mobile' | 'Payroll';
export const OWNERS: Owner[] = ['Backend', 'Billing', 'Helper support', 'Matching ops', 'Mobile', 'Payroll'];

/** A cell of "Who is affected": text, or a helper that links to their People page. */
export type Cell = string | { helper: number };

export interface Alert {
  n: number;
  name: string;
  /** The missing outcome, in one line. */
  about: string;
  /** Feature id (features.ts). */
  feature: string;
  flow: string;
  now: number;
  unit: string;
  window: string;
  /** Fires when now > threshold. */
  threshold: number;
  owner: Owner;
  kind: AffectedKind;
  /** Extra count under "Now", e.g. "69 helpers · 87 clients". */
  extra?: string;
  /** Weeks in a row above the threshold, up to 26. */
  weeks: number;
  /** The rule re-run as of each of the last 26 weeks, oldest first; the last is now. */
  history: number[];
  state: AlertState;
  /** The routes that make or fix this outcome ("METHOD /path"). */
  routes: string[];
  sql: string;
  /** The rows behind the count (at most 400). */
  affected: { cols: string[]; rows: Cell[][] };
}

const data = shiftTimes(fx as unknown as { generatedAt: number; alerts: Alert[] });

export const ALERTS: Alert[] = data.alerts;
export const alertOf = (n: number | string) => ALERTS.find((a) => a.n === Number(n));

const WEEK = 7 * DAY;
const year = (ms: number) => new Date(ms).getFullYear();
/** "since" for a rule: the week it crossed the line, or "before …" when it was above all 26. */
export function sinceOf(a: Alert): { text: string; sub: string } {
  if (a.state !== 'firing') {
    const fired = a.history.filter((v) => v > a.threshold).length;
    return { text: 'not firing', sub: fired ? `fired in ${fired} of 26 weeks` : 'not once in 26 weeks' };
  }
  if (a.weeks >= 26) return { text: `before ${day(NOW - 25 * WEEK)} ${year(NOW - 25 * WEEK)}`, sub: 'every one of the 26 weeks shown' };
  const at = NOW - (a.weeks - 1) * WEEK;
  return { text: `${day(at)} ${year(at)}`, sub: a.weeks === 1 ? 'this week' : `${a.weeks} weeks in a row` };
}

/** "> 0", "> 50" */
export const thresholdText = (a: Alert) => `> ${a.threshold.toLocaleString('en-US')}`;
/** How far over: "+61" or "3.3× the threshold". */
export function overText(a: Alert): string {
  if (a.state !== 'firing') return '';
  if (a.threshold === 0) return `+${a.now.toLocaleString('en-US')}`;
  return `${(a.now / a.threshold).toFixed(1)}× the threshold`;
}
