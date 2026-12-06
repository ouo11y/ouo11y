// Availability's data, from fixtures/availability.json (scripts/generate/availability.ts): the 13
// SLOs of the overview with their 28-day detail, the hard-down record and the error-budget policy.
import fx from '../../fixtures/availability.json';
import { shiftTimes } from '../shift';
import { DAY, NOW } from './core';
import type { Slo } from './overview';

export type Status = 'ship' | 'care' | 'reliability' | 'freeze';
export type Kind = 'requests' | 'sessions' | 'minutes' | 'jobs';
export const STATUS: Record<Status, { text: string; tone: 'green' | 'blue' | 'orange' | 'red' }> = {
  ship: { text: 'Ship features', tone: 'green' },
  care: { text: 'Ship with care', tone: 'blue' },
  reliability: { text: 'Reliability first', tone: 'orange' },
  freeze: { text: 'Feature freeze', tone: 'red' },
};
/** The policy's thresholds: budget left ≥ 50 % ship, 25–50 % care, 0–25 % reliability, < 0 freeze. */
export const statusOf = (left: number): Status => (left >= 0.5 ? 'ship' : left >= 0.25 ? 'care' : left >= 0 ? 'reliability' : 'freeze');

/** What spends a budget most: an endpoint, a job queue or an app error group. */
export type Consumer =
  | { kind: 'route'; method: string; route: string; bad: number; share: number; slow: boolean }
  | { kind: 'job'; queue: string; bad: number; share: number }
  | { kind: 'error'; group: string; app: 'helper-app' | 'admin-web'; title: string; bad: number; share: number };

export interface SloData extends Slo {
  sli: string;
  kind: Kind;
  owner: string;
  valid: number;
  bad: number;
  allowed: number;
  left: number; // fraction
  consumer?: Consumer;
  burn: { h1: number; h6: number; d3: number };
  perDay: { t: number; bad: number }[];
  burnDown: { t: number; v: number }[];
  burnHours: { t: number; v: number | null }[];
  routes: { method: string; route: string; bad: number; valid: number }[];
}
export interface SloRow extends SloData {
  status: Status;
}

/** One hard-down window: the API took no writes, or the probe found no ready instance. */
export interface Incident {
  start: number;
  end: number;
  down: number; // minutes
  zeroWrite?: number;
  probe?: number;
  usual?: number;
  rtoMet: boolean;
  holiday?: string;
  cause: string;
}

export interface AvailabilityFixture {
  generatedAt: number;
  policyVersion: string;
  slos: SloData[];
  incidents: Incident[];
  quarter: { label: string; from: number; allowed9995: number };
  recordFrom: number;
  quarters: { label: string; minutes: number; windows: number; part: boolean }[];
  backtest: { t: number; v: number }[];
  rule: { status: Status; band: string; what: string }[];
  triggers: { when: string; then: string; rule: string }[];
  owners: { slo: string; owner: string; paged: string; reads: string }[];
  planned: { title: string; text: string }[];
}

const data = shiftTimes(fx as unknown as AvailabilityFixture);

export const POLICY_VERSION = data.policyVersion;
export const SLOS: SloRow[] = data.slos.map((s) => ({ ...s, status: statusOf(s.left) }));
export const sloById = (id: string) => SLOS.find((s) => s.id === id);
/** The platform SLO: is the API reachable at all (the probe's minutes). */
export const PLATFORM = sloById('admin-api')!;

export const { incidents: INCIDENTS, quarter: QUARTER, recordFrom: RECORD_FROM, quarters, backtest, rule: RULE, triggers: TRIGGERS, owners: OWNERS, planned: PLANNED } = data;

export const inQuarter = INCIDENTS.filter((i) => i.start >= QUARTER.from && !i.holiday);
export const quarterMinutes = inQuarter.reduce((n, i) => n + i.down, 0);
export const lastIncident = INCIDENTS[0]!;
export const outages28 = INCIDENTS.filter((i) => i.probe !== undefined && i.start > NOW - 28 * DAY);
