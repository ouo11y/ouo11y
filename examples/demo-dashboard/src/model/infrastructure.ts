// Tendlo's fleet for the Infrastructure pages, from fixtures/infrastructure.json
// (scripts/generate/infrastructure.ts).
import fx from '../../fixtures/infrastructure.json';
import { KB } from '../backend/format';
import { DAY, NOW } from './core';
import { shiftTimes } from '../shift';

export interface Proc {
  name: string;
  what: string;
  mem: number;
  peak: number;
  cpu: number; // % of box
  started: number;
}
export interface Host {
  key: string;
  ip: string;
  role: string;
  hw: string;
  cpus: number;
  memTotal: number;
  disk: number; // bytes total
  os: string;
  up: number; // since
  cpu: number;
  cpuPeak: number;
  mem: number; // %
  diskPct: number;
  swap: number;
  growth: number; // bytes / day
  inodes: number;
  warn?: string;
  question: string;
  procs: Proc[];
  services: { name: string; image: string; state: string; restarts: number; mem: number }[];
}

export interface HostSeries {
  t: number[];
  cpu: number[];
  mem: number[];
  write: number[];
  disk: number[];
  swap: number[];
}

export interface VHost {
  host: string;
  binds: string;
  ups: string[];
  req: number;
  s5: number;
  c499: number;
  c4: number;
  p50: number;
  p95: number;
  timeout: string;
  body: string;
}

const d = shiftTimes(fx as unknown as {
  generatedAt: number;
  HOSTS: Host[];
  SERIES: Record<string, HostSeries>;
  DEPLOYS: { at: number; what: string; where: string; how: string }[];
  CERTS: { name: string; left: number; expires: number }[];
  PROBES: { url: string; code: number; ms: number; err: string }[];
  BACKUPS: { what: string; where: string; last: number; size: number; ok: boolean; restore: number }[];
  VHOSTS: VHost[];
  EDGE_SETTINGS: [string, string][];
  STATUS_MIX: { hours: number[]; s2: number[]; s3: number[]; s4: number[]; s5: number[]; total: number };
});

export const { HOSTS, DEPLOYS, PROBES, BACKUPS, VHOSTS, EDGE_SETTINGS, STATUS_MIX } = d;
/** Expiry dates sit months ahead, past what shiftTimes moves: they count from the reader's now. */
export const CERTS = d.CERTS.map((c) => ({ ...c, expires: NOW + c.left * DAY }));
export const hostByKey = (k: string) => HOSTS.find((h) => h.key === k);
/** 15-minute series over the last 24 h for one host's charts. */
export const hostSeries = (h: Host) => d.SERIES[h.key]!;

export const edgeTotals = (() => {
  const req = VHOSTS.reduce((a, v) => a + v.req, 0);
  const s5 = VHOSTS.reduce((a, v) => a + v.s5, 0);
  const c499 = VHOSTS.reduce((a, v) => a + v.c499, 0);
  const api = VHOSTS[0]!;
  return { req, s5, c499, api, limited: 212, kb: KB };
})();
