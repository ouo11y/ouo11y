// Jobs: every BullMQ queue of the Tendlo API, the ten crons and batches of the design first, with
// their runs. A run is one job: its attempts, its trace, its log lines and, for a batch, how many
// items it was meant to process and did.

import { DAY, HOUR, MIN, NOW, rng } from './core';

export type Result = 'ok' | 'retried' | 'failed' | 'noresult' | 'none';
export type RunResult = 'ok' | 'retried' | 'failed' | 'noresult' | 'open';

export interface Bulk {
  scope: string;
  total: number;
  succeeded: number;
  failed: number;
  status: 'completed' | 'completed_with_errors' | 'failed' | 'running';
}

export interface Job {
  queue: string;
  flow?: string;
  design?: string; // the design's run page, e.g. 9.2
  title?: string;
  summary?: string;
  schedule: string;
  every?: number; // ms between runs, for crons
  lastAgo?: number; // ms since the last run, for on-demand jobs
  runs24: number;
  failed: number; // runs that failed after all retries
  retried: number; // runs that failed once, then succeeded
  noResult: number;
  p95: number; // ms
  bulk?: Bulk;
  waiting: number;
  delayed: number;
  active: number;
  failedKept: number;
  userFacing?: boolean;
  source: 'audit' | 'metrics';
  error?: string; // the error of its failed attempts
  endpoint?: string; // the request that starts a run
}

export const JOBS: Job[] = [
  { queue: 'set-client-budget-hours', flow: 'F6', design: '9.1', title: 'Budget hours', summary: "Sets every active client's budget hours for the new month, in chunks of 50 clients.", schedule: '1st of the month, 00:30', lastAgo: 4 * DAY + 21 * HOUR, runs24: 0, failed: 0, retried: 0, noResult: 0, p95: 41 * MIN, bulk: { scope: 'month', total: 7_215, succeeded: 7_215, failed: 0, status: 'completed' }, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit' },
  { queue: 'confirm-all-months', flow: 'F2', design: '9.2', title: 'Confirm-All', summary: 'Confirms every helper month the office has checked, in one run started from the admin web.', schedule: 'on demand', lastAgo: 3 * DAY + 2 * HOUR, runs24: 0, failed: 0, retried: 0, noResult: 0, p95: 6 * MIN + 12_000, bulk: { scope: 'last month', total: 4_412, succeeded: 4_398, failed: 14, status: 'completed_with_errors' }, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit', error: 'MonthNotConfirmable: visit {id} has no signature', endpoint: 'POST /v2/admin/month-close/confirm-all' },
  { queue: 'calculate-client-invoices', flow: 'F3', design: '9.3', title: 'Client invoices', summary: 'Prices every confirmed month into one invoice per client.', schedule: 'on demand', lastAgo: 2 * DAY + 5 * HOUR, runs24: 0, failed: 0, retried: 0, noResult: 0, p95: 9 * MIN, bulk: { scope: 'last month', total: 6_965, succeeded: 6_904, failed: 61, status: 'completed_with_errors' }, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit', error: 'BudgetMissing: client {id} has no budget row for the month', endpoint: 'POST /v2/admin/invoices/calculate' },
  { queue: 'send-client-invoice-batch', flow: 'F3', design: '9.4', title: 'Invoice batch', summary: 'Sends the invoices as mails and printed letters.', schedule: 'on demand', lastAgo: 1 * DAY + 20 * HOUR, runs24: 0, failed: 1, retried: 0, noResult: 0, p95: 14 * MIN, bulk: { scope: 'last month', total: 6_904, succeeded: 6_898, failed: 6, status: 'completed_with_errors' }, waiting: 0, delayed: 0, active: 0, failedKept: 1, source: 'audit', error: 'LetterRejected: address incomplete (postcode)', endpoint: 'POST /v2/admin/invoices/send' },
  { queue: 'update-letter-statuses', flow: 'F3', design: '9.5', title: 'Letter statuses', summary: "Reads the letter service's delivery states back into each invoice.", schedule: 'hourly at :05', every: HOUR, runs24: 24, failed: 0, retried: 1, noResult: 0, p95: 7_400, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit', error: 'ETIMEDOUT letter service status call' },
  { queue: 'send-match-offers', flow: 'F5', design: '9.6', title: 'Match offers', summary: 'Offers each open request to the nearest free helpers, in stages.', schedule: 'daily 09:00 and 15:00', every: 12 * HOUR, runs24: 2, failed: 0, retried: 0, noResult: 0, p95: 11_800, waiting: 3, delayed: 41, active: 0, failedKept: 0, source: 'audit', userFacing: true },
  { queue: 'expire-match-offers', flow: 'F5', schedule: 'daily 00:00', every: DAY, runs24: 1, failed: 0, retried: 0, noResult: 0, p95: 820, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit' },
  { queue: 'remind-unsigned-visits', flow: 'F1', schedule: 'last day, 1st and 2nd · 08:00', lastAgo: 4 * DAY + 13 * HOUR, runs24: 0, failed: 0, retried: 0, noResult: 0, p95: 2_300, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit' },
  { queue: 'refresh-helper-pay-view', flow: 'F4', schedule: 'every 15 min', every: 15 * MIN, runs24: 96, failed: 0, retried: 0, noResult: 0, p95: 61, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'metrics' },
  { queue: 'export-helper-payroll', flow: 'F4', schedule: 'day 3 · 06:00', lastAgo: 2 * DAY + 15 * HOUR, runs24: 0, failed: 0, retried: 0, noResult: 0, p95: 3 * MIN, bulk: { scope: 'last month', total: 2_187, succeeded: 2_187, failed: 0, status: 'completed' }, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'audit' },
  // Queues outside the design: user-facing work and housekeeping.
  { queue: 'push-notifications', schedule: 'on event', lastAgo: 2 * MIN, runs24: 18_402, failed: 0, retried: 37, noResult: 0, p95: 340, waiting: 12, delayed: 0, active: 4, failedKept: 0, source: 'metrics', userFacing: true, error: 'messaging/registration-token-not-registered' },
  { queue: 'transactional-mail', schedule: 'on event', lastAgo: 6 * MIN, runs24: 1_206, failed: 0, retried: 4, noResult: 0, p95: 910, waiting: 0, delayed: 0, active: 1, failedKept: 0, source: 'metrics', userFacing: true, error: 'mail provider 429 Too Many Requests' },
  { queue: 'render-documents', schedule: 'on event', lastAgo: 14 * MIN, runs24: 612, failed: 0, retried: 0, noResult: 0, p95: 2_600, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'metrics', userFacing: true },
  { queue: 'generate-payslips', flow: 'F4', schedule: 'day 3 · 07:00', lastAgo: 2 * DAY + 14 * HOUR, runs24: 0, failed: 3, retried: 0, noResult: 0, p95: 4 * MIN, waiting: 0, delayed: 0, active: 0, failedKept: 3, source: 'audit', error: 'PayslipTemplateError: tax class missing for helper {id}' },
  { queue: 'helper-onboarding-steps', schedule: 'on event', lastAgo: 52 * MIN, runs24: 44, failed: 0, retried: 0, noResult: 6, p95: 1_100, waiting: 0, delayed: 18, active: 0, failedKept: 0, source: 'audit' },
  { queue: 'sync-calendar-feeds', schedule: 'every 30 min', every: 30 * MIN, runs24: 48, failed: 0, retried: 0, noResult: 0, p95: 4_900, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'metrics' },
  { queue: 'cleanup-expired-sessions', schedule: 'daily 03:00', every: DAY, runs24: 1, failed: 0, retried: 0, noResult: 0, p95: 1_700, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'metrics' },
  { queue: 'archive-old-visit-photos', schedule: 'Sundays 02:00', lastAgo: 5 * DAY + 19 * HOUR, runs24: 0, failed: 0, retried: 0, noResult: 0, p95: 0, waiting: 0, delayed: 0, active: 0, failedKept: 0, source: 'metrics' },
];

export const jobOf = (q: string) => JOBS.find((j) => j.queue === q);
export const lastRunOf = (j: Job): number => (j.every ? Math.floor((NOW - 5 * MIN) / j.every) * j.every + 5 * MIN : NOW - (j.lastAgo ?? DAY));
export const resultOf = (j: Job): Result =>
  j.failed > 0 ? 'failed' : j.retried > 0 ? 'retried' : j.noResult > 0 ? 'noresult' : j.runs24 > 0 || j.lastAgo ? 'ok' : 'none';

export interface Run {
  id: string;
  started: number;
  attempts: number;
  ms: number;
  result: RunResult;
  error?: string;
  trace: string;
  by: string;
}

/** The newest runs of a queue (at most 40), newest first. */
export function runsOf(j: Job): Run[] {
  const r = rng([...j.queue].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0);
  const n = Math.min(40, Math.max(j.every ? 12 : 6, j.runs24));
  const gap = j.every ?? (j.runs24 > 0 ? DAY / j.runs24 : 30 * DAY);
  const first = lastRunOf(j);
  const base = r.int(10_000, 90_000);
  let fails = j.failed;
  let retries = j.retried;
  let noRes = j.noResult;
  return Array.from({ length: n }, (_, i) => {
    const started = first - i * gap - (j.every ? 0 : r.int(0, 40) * MIN);
    let result: RunResult = 'ok';
    let attempts = 1;
    if (i === 0 && fails > 0) { result = 'failed'; attempts = 3; fails--; }
    else if (retries > 0 && r.chance(0.5)) { result = 'retried'; attempts = 2; retries--; }
    else if (noRes > 0 && r.chance(0.5)) { result = 'noresult'; attempts = 0; noRes--; }
    else if (fails > 0 && r.chance(0.3)) { result = 'failed'; attempts = 3; fails--; }
    const ms = Math.round(j.p95 * (0.55 + r.next() * 0.45));
    return {
      id: String(base + n - i),
      started,
      attempts,
      ms: result === 'noresult' ? 0 : ms,
      result,
      error: result === 'failed' || result === 'retried' ? j.error : undefined,
      trace: r.hex(32),
      by: j.endpoint ? `staff ${r.pick(['office-north', 'billing', 'office-south'])}` : j.every || j.schedule.includes(':') || j.schedule.includes('day') ? 'cron' : 'API event',
    };
  });
}

export interface LogLine {
  at: number;
  level: 'info' | 'warn' | 'error';
  logger: string;
  msg: string;
}

/** What one run recorded: timeline, logs and errors. */
export function detailOf(j: Job, run: Run) {
  const r = rng(Number(run.id) % 100000);
  const end = run.started + run.ms;
  const lines: { at: number; to?: number; text: string; tone?: 'good' | 'bad'; source: string }[] = [];
  lines.push({ at: run.started - 1200, text: `Queued by ${run.by}`, source: 'job_audit' });
  lines.push({ at: run.started, text: 'Attempt 1 started', source: 'job_audit' });
  const logs: LogLine[] = [{ at: run.started, level: 'info', logger: j.queue, msg: `job ${run.id} started (attempt 1)` }];
  if (j.bulk) {
    const chunks = Math.ceil(j.bulk.total / 50);
    lines.push({ at: run.started + 800, to: end - 2000, text: `${chunks} chunks of 50, ${j.bulk.succeeded.toLocaleString('en-US')} of ${j.bulk.total.toLocaleString('en-US')} items done`, source: 'bulk run' });
    logs.push({ at: run.started + 900, level: 'info', logger: j.queue, msg: `processing ${j.bulk.total} items in ${chunks} chunks` });
    if (j.bulk.failed) {
      lines.push({ at: end - 4000, text: `${j.bulk.failed} items failed`, tone: 'bad', source: 'bulk run' });
      for (let k = 0; k < Math.min(4, j.bulk.failed); k++) logs.push({ at: run.started + r.int(2000, run.ms - 5000), level: 'warn', logger: j.queue, msg: (j.error ?? 'item failed').replace('{id}', String(r.int(10000, 99999))) });
    }
  }
  if (run.result === 'retried' || run.result === 'failed') {
    lines.push({ at: run.started + Math.round(run.ms * 0.3), text: `Attempt 1 failed: ${j.error}`, tone: 'bad', source: 'job_audit' });
    logs.push({ at: run.started + Math.round(run.ms * 0.3), level: 'error', logger: j.queue, msg: (j.error ?? 'failed').replace('{id}', String(r.int(10000, 99999))) });
    lines.push({ at: run.started + Math.round(run.ms * 0.3) + 30_000, text: 'Attempt 2 started (backoff 30 s)', source: 'job_audit' });
  }
  if (run.result === 'failed') {
    lines.push({ at: end, text: 'Failed after 3 attempts', tone: 'bad', source: 'job_audit' });
    logs.push({ at: end, level: 'error', logger: j.queue, msg: `job ${run.id} failed after 3 attempts` });
  } else if (run.result === 'noresult') {
    lines.push({ at: run.started + HOUR, text: 'No result after 1 h: still delayed for its next stage', tone: 'bad', source: 'job_audit' });
  } else {
    lines.push({ at: end, text: `Completed in ${Math.round(run.ms / 1000)} s`, tone: 'good', source: 'job_audit' });
    logs.push({ at: end, level: 'info', logger: j.queue, msg: `job ${run.id} completed` });
  }
  logs.sort((a, b) => a.at - b.at);
  lines.sort((a, b) => a.at - b.at);
  const errors: { message: string; count: number; from: string }[] = [];
  if (j.bulk?.failed) errors.push({ message: j.error ?? 'item failed', count: j.bulk.failed, from: 'bulk run items' });
  if (run.result === 'failed' || run.result === 'retried') errors.push({ message: j.error ?? 'failed', count: run.result === 'failed' ? 3 : 1, from: 'job_audit attempts' });
  return { lines, logs, errors, children: j.bulk ? Math.ceil(j.bulk.total / 50) : 0 };
}
