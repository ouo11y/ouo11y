// The production Postgres (tendlo_production) for the Database pages: server numbers, where DB
// time goes, statements, signatures and tables. Routes are the Endpoints page's own.
import { DAY, NOW, rng } from './core';
import { GB, KB, MB } from '../backend/format';

export const DB = {
  name: 'tendlo_production',
  cluster: 'pg-main (Patroni, 2 nodes) behind db.internal',
  size: 6.82 * GB,
  growth: 1.94 * GB,
  since: NOW - 14 * DAY,
  tps: 9,
  commits: 791_440,
  rollbacks: 64,
  conns: 38,
  maxConns: 500,
  peakConns: 77,
  lagMax: 412 * KB,
  connectShare: 41,
  connects: 31_208,
  connectMean: 81,
};

export interface SpanKind {
  kind: string;
  note?: string;
  spans: number;
  time: number; // seconds
}

export const SPAN_KINDS: SpanKind[] = [
  { kind: 'db.connect', note: 'a new pool connection: TCP + TLS + auth through the pooler', spans: 31_208, time: 2_528 },
  { kind: 'SELECT', spans: 528_114, time: 2_471 },
  { kind: 'REFRESH MATERIALIZED VIEW', spans: 288, time: 402 },
  { kind: 'SET', note: 'time zone and statement timeout: once per new connection', spans: 31_208, time: 171 },
  { kind: 'WITH', spans: 6_022, time: 148 },
  { kind: 'INSERT', spans: 11_904, time: 44.1 },
  { kind: 'UPDATE', spans: 7_310, time: 29.8 },
  { kind: 'COMMIT', spans: 9_118, time: 27.2 },
  { kind: 'DELETE', spans: 2_644, time: 19.6 },
  { kind: 'BEGIN', spans: 9_182, time: 8.1 },
  { kind: 'ROLLBACK', spans: 64, time: 0.1 },
];

export interface Stmt {
  op: string;
  calls: number;
  time: number;
  p95: number; // ms
}

export const STATEMENTS: Stmt[] = [
  { op: 'SELECT', calls: 566_802, time: 2_519, p95: 31 },
  { op: 'REFRESH MATERIALIZED VIEW', calls: 288, time: 398, p95: 4_100 },
  { op: 'WITH', calls: 9_410, time: 262, p95: 47 },
  { op: 'SET', calls: 32_660, time: 168, p95: 36 },
  { op: 'INSERT', calls: 12_204, time: 46.0, p95: 14 },
  { op: 'COMMIT', calls: 18_410, time: 41.3, p95: 7 },
  { op: 'UPDATE', calls: 7_402, time: 30.1, p95: 21 },
  { op: 'DELETE', calls: 2_630, time: 19.4, p95: 10 },
  { op: 'BEGIN', calls: 18_466, time: 12.0, p95: 4 },
  { op: 'ROLLBACK', calls: 64, time: 0.1, p95: 4 },
];

export const SIZE14 = (() => {
  const r = rng(5501);
  let v = DB.size - DB.growth;
  return Array.from({ length: 14 }, (_, i) => {
    v += (DB.growth / 13) * (0.6 + r.next() * 0.8) * (i ? 1 : 0);
    return { t: NOW - (13 - i) * DAY, v: Math.min(v, DB.size) };
  }).map((p, i, a) => (i === a.length - 1 ? { ...p, v: DB.size } : p));
})();

// ----- signatures ----------------------------------------------------------------------------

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

const HELPER_COLS = 'SELECT "id", "public_id", "first_name", "last_name", "email", "phone", "status", "rate_level", "contract_type", "start_date", "end_date", "home_zip", "work_areas", "languages", "driving_licence", "has_car", "bank_account_ref", "tax_class", "insurance_ref", "onboarded_at", "last_login_at", "push_token", "app_version", "created_at", "updated_at", "deleted_at" FROM "helpers" WHERE "id" = $1 AND "deleted_at" IS NULL';

export const SIGS: Sig[] = [
  { id: 'helpers-by-id', op: 'SELECT', sql: HELPER_COLS, tables: ['helpers'], calls: 104, time: 452, max: 17, by: [{ route: 'GET /v2/helpers/{id}/visits', calls: 22 }, { route: 'GET /v2/notifications/count', calls: 19 }, { route: 'GET /v2/helpers/{id}/clients', calls: 12 }] },
  { id: 'visits-today', op: 'SELECT', sql: 'SELECT v.*, c."first_name", c."last_name", c."street", c."zip" FROM "visits" v JOIN "clients" c ON c."id" = v."client_id" WHERE v."helper_id" = $1 AND v."starts_at" >= $2 AND v."starts_at" < $3 ORDER BY v."starts_at"', tables: ['visits', 'clients'], calls: 41, time: 288, max: 31, by: [{ route: 'GET /v2/helpers/{id}/visits', calls: 41 }] },
  { id: 'rate-levels', op: 'SELECT', sql: 'SELECT "effective_from", "level", "hourly_rate_cents", "hours_required" FROM "helper_rate_levels" ORDER BY "effective_from", "level" OFFSET $1', tables: ['helper_rate_levels'], calls: 48, time: 241, max: 12, by: [{ route: 'GET /v2/helpers/{id}/rate-levels', calls: 31 }, { route: 'GET /v2/helpers/{id}/home', calls: 17 }] },
  { id: 'open-reports', op: 'SELECT', sql: 'SELECT v."id", v."ends_at" FROM "visits" v LEFT JOIN "visit_reports" r ON r."visit_id" = v."id" WHERE v."helper_id" = $1 AND v."ends_at" < now() AND r."id" IS NULL', tables: ['visits', 'visit_reports'], calls: 22, time: 204, max: 29, by: [{ route: 'GET /v2/visits/open-reports', calls: 22 }] },
  { id: 'invitations-pending', op: 'SELECT', sql: 'SELECT i.*, c."first_name", c."zip", (SELECT count(*) FROM "invitations" x WHERE x."client_id" = c."id" AND x."status" IN ($1)) = $2 AS "only_one_helper" FROM "helper_invitations" i JOIN "invitations" v ON v."id" = i."invitation_id" JOIN "clients" c ON c."id" = v."client_id" WHERE i."helper_id" = $3 AND i."status" = $4', tables: ['helper_invitations', 'invitations', 'clients'], calls: 14, time: 196, max: 44, by: [{ route: 'GET /v2/invitations/helper/pending', calls: 14 }] },
  { id: 'popups', op: 'SELECT', sql: 'SELECT DISTINCT ON ("type") "id", "helper_id", "type", "last_seen_at", "solved_at" FROM "helper_popups" WHERE "helper_id" = $1 AND "type" IN ($2) AND "deleted_at" IS NULL ORDER BY "type", "created_at" DESC', tables: ['helper_popups'], calls: 5, time: 181, max: 52, by: [{ route: 'GET /v2/helpers/popups', calls: 5 }] },
  { id: 'month-current', op: 'WITH', sql: 'WITH m AS (SELECT * FROM "monthly_visits" WHERE "helper_id" = $1 AND "month" = $2) SELECT m.*, sum(v."minutes") FROM m JOIN "visits" v ON v."monthly_visit_id" = m."id" GROUP BY m."id"', tables: ['monthly_visits', 'visits'], calls: 12, time: 168, max: 38, by: [{ route: 'GET /v2/helpers/{id}/months/current', calls: 12 }] },
  { id: 'notif-count', op: 'SELECT', sql: 'SELECT count(*) FROM "notifications" WHERE "helper_id" = $1 AND "read_at" IS NULL', tables: ['notifications'], calls: 38, time: 121, max: 9, by: [{ route: 'GET /v2/notifications/count', calls: 38 }] },
  { id: 'signature-insert', op: 'INSERT', sql: 'INSERT INTO "signatures" ("visit_id", "image_key", "signed_at", "lat", "lng", "device") VALUES ($1, $2, $3, $4, $5, $6) RETURNING "id"', tables: ['signatures'], calls: 3, time: 22, max: 11, by: [{ route: 'POST /v2/visits/{id}/signature', calls: 3 }] },
  { id: 'visit-sign-update', op: 'UPDATE', sql: 'UPDATE "visits" SET "status" = $1, "signature_id" = $2, "updated_at" = $3 WHERE "id" = $4', tables: ['visits'], calls: 3, time: 14, max: 6, by: [{ route: 'POST /v2/visits/{id}/signature', calls: 3 }] },
  { id: 'confirm-all-update', op: 'UPDATE', sql: 'UPDATE "monthly_visits" SET "status" = $1, "confirmed_at" = $2, "confirmed_by" = $3 WHERE "id" = $4', tables: ['monthly_visits'], calls: 50, time: 160, max: 8, by: [{ route: 'POST /v2/admin/month-close/confirm-all', calls: 50 }] },
  { id: 'kpis', op: 'WITH', sql: 'WITH s AS (SELECT "status", count(*) FROM "monthly_visits" WHERE "month" = $1 GROUP BY "status"), v AS (SELECT count(*) FILTER (WHERE "signature_id" IS NULL) FROM "visits" WHERE "starts_at" >= $2) SELECT * FROM s, v', tables: ['monthly_visits', 'visits'], calls: 4, time: 141, max: 61, by: [{ route: 'GET /v2/admin/kpis', calls: 4 }] },
  { id: 'pay-mv-refresh', op: 'REFRESH', sql: 'REFRESH MATERIALIZED VIEW CONCURRENTLY "helper_pay_mv"', tables: ['helper_pay_mv'], calls: 1, time: 2_900, max: 2_900, by: [{ route: 'job refresh-pay-views', calls: 1 }] },
  { id: 'session-touch', op: 'UPDATE', sql: 'UPDATE "helpers" SET "last_login_at" = $1, "app_version" = $2 WHERE "id" = $3', tables: ['helpers'], calls: 6, time: 25, max: 7, by: [{ route: 'POST /v2/auth/helper/session', calls: 4 }, { route: 'POST /v2/auth/helper/refresh', calls: 2 }] },
  { id: 'report-upsert', op: 'INSERT', sql: 'INSERT INTO "visit_reports" ("visit_id", "tasks", "notes", "minutes") VALUES ($1, $2, $3, $4) ON CONFLICT ("visit_id") DO UPDATE SET "tasks" = EXCLUDED."tasks", "notes" = EXCLUDED."notes", "minutes" = EXCLUDED."minutes"', tables: ['visit_reports'], calls: 4, time: 19, max: 8, by: [{ route: 'PATCH /v2/visits/{id}/report', calls: 4 }] },
  { id: 'set-tz', op: 'SET', sql: "SET TIME ZONE 'Europe/Berlin'; SET statement_timeout = $1", tables: [], calls: 19, time: 98, max: 14, by: [{ route: '(every new connection)', calls: 19 }] },
  { id: 'begin', op: 'BEGIN', sql: 'BEGIN', tables: [], calls: 17, time: 9, max: 2, by: [{ route: 'POST /v2/visits/{id}/signature', calls: 3 }, { route: 'POST /v2/visits', calls: 4 }] },
  { id: 'commit', op: 'COMMIT', sql: 'COMMIT', tables: [], calls: 17, time: 21, max: 4, by: [{ route: 'POST /v2/visits/{id}/signature', calls: 3 }, { route: 'POST /v2/visits', calls: 4 }] },
  { id: 'notif-delete', op: 'DELETE', sql: 'DELETE FROM "notifications" WHERE "helper_id" = $1 AND "created_at" < $2', tables: ['notifications'], calls: 2, time: 17, max: 10, by: [{ route: 'job prune-notifications', calls: 2 }] },
  { id: 'budget-by-client', op: 'SELECT', sql: 'SELECT "month", "hours", "used_hours" FROM "client_budget_hours" WHERE "client_id" = $1 ORDER BY "month" DESC LIMIT $2', tables: ['client_budget_hours'], calls: 3, time: 11, max: 5, by: [{ route: 'GET /v2/budgets/{clientId}', calls: 3 }] },
];

export const SIG_SAMPLE = { traces: 100, statements: SIGS.reduce((a, s) => a + s.calls, 0), time: SIGS.reduce((a, s) => a + s.time, 0) };

// ----- tables ------------------------------------------------------------------------------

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

// Listed small, scaled to the database's size below (the pay view keeps its own, measured size).
const TABLES_RAW: Tbl[] = [
  { name: 'visits', flows: ['F1', 'F2'], keys: 'helper_id, client_id, monthly_visit_id → monthly_visits, signature_id → signatures; status, starts_at, ends_at', heap: 148 * MB, idx: 91 * MB, toast: 0, rows: 488_210, chain: true },
  { name: 'helper_invitations', flows: ['F5'], keys: 'invitation_id → invitations, helper_id → helpers; status, offered_at', heap: 171 * MB, idx: 112 * MB, toast: 0, rows: 802_114, chain: true },
  { name: 'signatures', flows: ['F1'], keys: 'visit_id → visits; image_key (object storage), signed_at, lat, lng', heap: 61 * MB, idx: 22 * MB, toast: 84 * MB, rows: 471_905, chain: true },
  { name: 'client_invoices', flows: ['F3'], keys: 'client_id; month, status; batch_id → invoice_batches', heap: 98 * MB, idx: 41 * MB, toast: 22 * MB, rows: 131_806, chain: true },
  { name: 'client_helper_distances', flows: ['F5'], keys: 'client_id, helper_id; meters', heap: 112 * MB, idx: 64 * MB, toast: 0, rows: 3_904_221 },
  { name: 'documents', flows: ['F1', 'F7'], keys: 'client_id, helper_id; kind, month (signed monthly PDFs)', heap: 44 * MB, idx: 18 * MB, toast: 61 * MB, rows: 602_118 },
  { name: 'notifications', flows: [], keys: 'helper_id; read_at, created_at', heap: 86 * MB, idx: 31 * MB, toast: 0, rows: 1_840_331 },
  { name: 'visit_reports', flows: ['F1'], keys: 'visit_id → visits (unique); tasks, minutes', heap: 39 * MB, idx: 11 * MB, toast: 4 * MB, rows: 244_870, chain: true },
  { name: 'monthly_visits', flows: ['F2', 'F3', 'F4'], keys: 'helper_id, client_id, month; status, confirmed_at, billed', heap: 31 * MB, idx: 19 * MB, toast: 0, rows: 168_402, chain: true },
  { name: 'clients', flows: ['F8', 'F6'], keys: 'id, budget_hours_now, budget_hours_saved, invoice_by_post', heap: 29 * MB, idx: 9 * MB, toast: 3 * MB, rows: 21_406, chain: true },
  { name: 'helpers', flows: ['F7'], keys: 'id, status, rate_level; bank_account_ref, tax_class for payroll (names only); 26 columns', heap: 18 * MB, idx: 7 * MB, toast: 2 * MB, rows: 19_877, chain: true },
  { name: 'invitations', flows: ['F5'], keys: 'client_id → clients; status, stage, budget_mode', heap: 12 * MB, idx: 6 * MB, toast: 0, rows: 49_310, chain: true },
  { name: 'client_budget_hours', flows: ['F6'], keys: 'client_id; month, hours (job 1st 00:30)', heap: 11 * MB, idx: 6 * MB, toast: 0, rows: 141_209, chain: true },
  { name: 'helper_payouts', flows: ['F4'], keys: 'helper_id; month, amount_cents, exported_at', heap: 14 * MB, idx: 8 * MB, toast: 0, rows: 61_744, chain: true },
  { name: 'helper_pay_mv', flows: ['F4'], keys: 'materialized view from visits + bonuses + rate levels, refreshed */15', heap: 8.2 * MB, idx: 4.4 * MB, toast: 0, rows: 59_310, chain: true },
  { name: 'letters', flows: ['F3', 'F9'], keys: 'client_id; status from the post provider (webhook)', heap: 13 * MB, idx: 5 * MB, toast: 0, rows: 128_032 },
  { name: 'emails', flows: ['F3', 'F9'], keys: 'to_kind, template, status (webhook)', heap: 26 * MB, idx: 9 * MB, toast: 7 * MB, rows: 402_877 },
  { name: 'helper_bonuses', flows: ['F4'], keys: 'helper_id; month, kind, amount_cents', heap: 0.4 * MB, idx: 0.2 * MB, toast: 0, rows: 3_412 },
  { name: 'invoice_batches', flows: ['F3'], keys: 'month, created_by; status', heap: 0.6 * MB, idx: 0.2 * MB, toast: 0, rows: 412 },
  { name: 'job_runs', flows: ['Jobs'], keys: 'job, started_at, ended_at, status', heap: 9 * MB, idx: 3 * MB, toast: 1 * MB, rows: 96_221 },
];
export const TABLES: Tbl[] = TABLES_RAW.map((t) => (t.name === 'helper_pay_mv' ? t : { ...t, heap: t.heap * 3.9, idx: t.idx * 3.9, toast: t.toast * 3.9 }));
export const tblTotal = (t: Tbl) => t.heap + t.idx + t.toast;

export const INDEX_ADVICE = {
  duplicates: [
    { table: 'helper_invitations', indexes: ['helper_invitations_helper_id_idx', 'helper_invitations_helper_status_idx (helper_id, status)'], size: 148 * MB },
    { table: 'notifications', indexes: ['notifications_helper_idx', 'idx_notifications_helper_id'], size: 86 * MB },
  ],
  neverAnalyzed: ['helper_bonuses', 'invoice_batches'],
  largest: [
    { name: 'client_helper_distances_pkey', table: 'client_helper_distances', size: 160 * MB, of: 0.37, kind: 'btree, unique' },
    { name: 'helper_invitations_helper_status_idx', table: 'helper_invitations', size: 129 * MB, of: 0.19, kind: 'btree' },
    { name: 'visits_helper_starts_idx', table: 'visits', size: 113 * MB, of: 0.2, kind: 'btree' },
    { name: 'notifications_helper_idx', table: 'notifications', size: 47 * MB, of: 0.14, kind: 'btree' },
    { name: 'idx_notifications_helper_id', table: 'notifications', size: 43 * MB, of: 0.13, kind: 'btree (duplicate)' },
  ],
};

// ----- one query, one view --------------------------------------------------------------------

export const HELPERS_BY_ID = {
  calls: 101_480,
  appTime: 529,
  p50: 3,
  p95: 15,
  p99: 31,
  shareOfQueryTime: 14.2,
  columns: 26,
  perDay: [96_204, 104_388, 101_922, 99_816, 102_740, 108_115, 101_480],
  callers: [
    { route: 'GET /v2/helpers/{id}/visits', traces: 214, typical: 46, slowest: 271 },
    { route: 'GET /v2/notifications/count', traces: 196, typical: 12, slowest: 48 },
    { route: 'GET /v2/app/config', traces: 0, typical: 0, slowest: 0 },
    { route: 'GET /v2/helpers/{id}/clients', traces: 103, typical: 55, slowest: 318 },
    { route: 'GET /v2/visits/open-reports', traces: 92, typical: 24, slowest: 241 },
    { route: 'GET /v2/helpers/{id}/months/current', traces: 75, typical: 33, slowest: 229 },
    { route: 'GET /v2/invitations/helper/pending', traces: 59, typical: 40, slowest: 236 },
    { route: 'GET /v2/helpers/{id}/home', traces: 55, typical: 98, slowest: 311 },
    { route: 'GET /v2/helpers/popups', traces: 52, typical: 70, slowest: 290 },
    { route: 'GET /v2/helpers/{id}/rate-levels', traces: 48, typical: 24, slowest: 182 },
    { route: 'GET /v2/helper-todos', traces: 33, typical: 52, slowest: 117 },
    { route: 'GET /v2/notifications', traces: 14, typical: 19, slowest: 41 },
    { route: 'PATCH /v2/visits/{id}/report', traces: 13, typical: 44, slowest: 168 },
    { route: 'POST /v2/visits', traces: 12, typical: 55, slowest: 201 },
    { route: 'GET /v2/helpers/{id}/payslips', traces: 9, typical: 47, slowest: 120 },
    { route: 'POST /v2/visits/{id}/signature', traces: 6, typical: 279, slowest: 488 },
  ].filter((c) => c.traces > 0),
};

export const PAY_VIEWS = [
  { name: 'helper_pay_mv', refreshes: 96, mean: 2_900, size: 12.6 * MB, rows: 59_310 },
  { name: 'helper_hours_mv', refreshes: 96, mean: 1_300, size: 4.1 * MB, rows: 12_204 },
  { name: 'payroll_export_view', refreshes: 96, mean: 520, size: 3.2 * MB, rows: 7_018 },
];

export const PAY_MV = {
  columns: [
    ['helper_id', 'integer', '0.0 %', '13 % of rows', '4 B'],
    ['month', 'date', '0.0 %', '58', '4 B'],
    ['first_name', 'character varying(60)', '0.0 %', '3,104', '7 B'],
    ['last_name', 'character varying(60)', '0.0 %', '5,880', '8 B'],
    ['status', 'smallint', '0.0 %', '4', '2 B'],
    ['end_date', 'date', '54.1 %', '811', '4 B'],
    ['minutes_total', 'integer', '0.0 %', '22 % of rows', '4 B'],
    ['rate_level', 'smallint', '0.0 %', '6', '2 B'],
    ['exported', 'boolean', '0.0 %', '2', '1 B'],
    ['base_cents', 'bigint', '0.0 %', '9,402', '8 B'],
    ['bonus_cents', 'bigint', '0.0 %', '38', '8 B'],
    ['total_cents', 'bigint', '0.0 %', '11,207', '8 B'],
  ],
  indexes: [
    { name: 'helper_pay_mv_pk', size: 2.4 * MB, def: 'UNIQUE btree (helper_id, month)' },
    { name: 'helper_pay_mv_name_idx', size: 1.1 * MB, def: 'btree (last_name, first_name)' },
    { name: 'helper_pay_mv_exported_idx', size: 0.5 * MB, def: 'btree (exported)' },
    { name: 'helper_pay_mv_status_idx', size: 0.4 * MB, def: 'btree (status, month)' },
  ],
  def: `SELECT h.id AS helper_id,
       m.month,
       h.first_name, h.last_name, h.status, h.end_date,
       sum(v.minutes) AS minutes_total,
       rl.level AS rate_level,
       (p.exported_at IS NOT NULL) AS exported,
       sum(v.minutes) * rl.hourly_rate_cents / 60 AS base_cents,
       coalesce(b.bonus_cents, 0) AS bonus_cents,
       sum(v.minutes) * rl.hourly_rate_cents / 60 + coalesce(b.bonus_cents, 0) AS total_cents
  FROM helpers h
  JOIN monthly_visits m ON m.helper_id = h.id AND m.status = 'confirmed'
  JOIN visits v ON v.monthly_visit_id = m.id
  JOIN helper_rate_levels rl ON rl.level = h.rate_level AND rl.effective_from <= m.month
  LEFT JOIN helper_payouts p ON p.helper_id = h.id AND p.month = m.month
  LEFT JOIN (SELECT helper_id, month, sum(amount_cents) AS bonus_cents FROM helper_bonuses GROUP BY 1, 2) b
         ON b.helper_id = h.id AND b.month = m.month
 GROUP BY h.id, m.month, rl.level, rl.hourly_rate_cents, p.exported_at, b.bonus_cents`,
  callers: [
    { route: 'job refresh-pay-views', traces: 96, typical: 5_100, slowest: 5_900 },
    { route: 'GET /v2/admin/payroll/export', traces: 17, typical: 880, slowest: 1_910 },
    { route: 'GET /v2/helpers/{id}/payslips', traces: 9, typical: 44, slowest: 120 },
  ],
  refresh14: (() => {
    const r = rng(661);
    return Array.from({ length: 14 }, (_, i) => ({ t: NOW - (13 - i) * DAY, v: 1500 + i * 25 + r.int(-120, 160) }));
  })(),
};

// ----- flows ------------------------------------------------------------------------------

export const FLOW_NAMES: Record<string, string> = {
  F1: 'Visits & signatures',
  F2: 'Month close',
  F3: 'Client invoices',
  F4: 'Helper payroll',
  F5: 'Matching',
  F6: 'Budget hours',
  F7: 'Helper onboarding',
  F8: 'Client onboarding',
  F9: 'Letters & mail',
  Jobs: 'Jobs',
};

export const FLOW_ENTRY: Record<string, string> = {
  F1: 'POST /v2/visits/{id}/signature',
  F2: 'POST /v2/admin/month-close/confirm-all',
  F3: 'POST /v2/admin/invoices/calculate-all',
  F4: 'GET /v2/admin/payroll/export',
  F5: 'POST /v2/admin/matching/offers',
  F6: 'GET /v2/admin/clients/{id}/budget',
  F7: 'GET /v2/admin/helpers/{id}',
  F8: 'GET /v2/admin/clients',
  F9: 'POST /v2/webhooks/post-letters',
  Jobs: 'job refresh-pay-views, the budget job (1st 00:30)',
};
