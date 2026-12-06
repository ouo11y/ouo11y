// Jobs' data, from fixtures/jobs.json (scripts/generate/jobs.ts): every BullMQ queue of the Tendlo
// API with its newest runs, and what each run recorded.
import fx from '../../fixtures/jobs.json';
import { shiftTimes } from '../shift';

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
  lastRun: number; // epoch ms of the newest run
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

export interface LogLine {
  at: number;
  level: 'info' | 'warn' | 'error';
  logger: string;
  msg: string;
}

export interface JobDetail {
  lines: { at: number; to?: number; text: string; tone?: 'good' | 'bad'; source: string }[];
  logs: LogLine[];
  errors: { message: string; count: number; from: string }[];
  children: number;
}

interface Fixture {
  generatedAt: number;
  jobs: Job[];
  runs: Record<string, Run[]>;
  details: Record<string, Record<string, JobDetail>>;
}
const data = shiftTimes(fx as unknown as Fixture);

export const JOBS: Job[] = data.jobs;
export const jobOf = (q: string) => JOBS.find((j) => j.queue === q);
export const lastRunOf = (j: Job): number => j.lastRun;
export const resultOf = (j: Job): Result =>
  j.failed > 0 ? 'failed' : j.retried > 0 ? 'retried' : j.noResult > 0 ? 'noresult' : j.runs24 > 0 || j.lastAgo ? 'ok' : 'none';
/** The newest runs of a queue (at most 40), newest first. */
export const runsOf = (j: Job): Run[] => data.runs[j.queue] ?? [];
/** What one run recorded: timeline, logs and errors. */
export const detailOf = (j: Job, run: Run): JobDetail => data.details[j.queue]?.[run.id] ?? { lines: [], logs: [], errors: [], children: 0 };
