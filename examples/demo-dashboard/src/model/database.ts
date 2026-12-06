// The production Postgres (tendlo_production) for the Database pages, from fixtures/database.json
// (scripts/generate/database.ts).
import fx from '../../fixtures/database.json';
import { shiftTimes } from '../shift';

export interface Caller {
  route: string;
  traces: number;
  typical: number;
  slowest: number;
}

export interface SpanKind {
  kind: string;
  note?: string;
  spans: number;
  time: number; // seconds
}
export interface Stmt {
  op: string;
  calls: number;
  time: number;
  p95: number; // ms
}
export interface Sig {
  id: string;
  op: string;
  sql: string;
  tables: string[];
  calls: number; // in the sample
  time: number; // ms in the sample
  max: number;
  by: { route: string; calls: number }[];
}
export interface Tbl {
  name: string;
  flows: string[];
  keys: string;
  heap: number;
  idx: number;
  toast: number;
  rows: number;
  chain?: boolean;
}

const d = shiftTimes(fx as unknown as {
  generatedAt: number;
  DB: { name: string; cluster: string; size: number; growth: number; since: number; tps: number; commits: number; rollbacks: number; conns: number; maxConns: number; peakConns: number; lagMax: number; connectShare: number; connects: number; connectMean: number };
  SPAN_KINDS: SpanKind[];
  STATEMENTS: Stmt[];
  SIZE14: { t: number; v: number }[];
  SIGS: Sig[];
  TABLES: Tbl[];
  INDEX_ADVICE: {
    duplicates: { table: string; indexes: string[]; size: number }[];
    neverAnalyzed: string[];
    largest: { name: string; table: string; size: number; of: number; kind: string }[];
  };
  HELPERS_BY_ID: { calls: number; appTime: number; p50: number; p95: number; p99: number; shareOfQueryTime: number; columns: number; perDay: number[]; callers: Caller[] };
  PAY_VIEWS: { name: string; refreshes: number; mean: number; size: number; rows: number }[];
  PAY_MV: { columns: string[][]; indexes: { name: string; size: number; def: string }[]; def: string; callers: Caller[]; refresh14: { t: number; v: number }[] };
  FLOW_NAMES: Record<string, string>;
  FLOW_ENTRY: Record<string, string>;
});

export const { DB, SPAN_KINDS, STATEMENTS, SIZE14, SIGS, TABLES, INDEX_ADVICE, HELPERS_BY_ID, PAY_VIEWS, PAY_MV, FLOW_NAMES, FLOW_ENTRY } = d;
export const SIG_SAMPLE = { traces: 100, statements: SIGS.reduce((a, s) => a + s.calls, 0), time: SIGS.reduce((a, s) => a + s.time, 0) };
export const tblTotal = (t: Tbl) => t.heap + t.idx + t.toast;
