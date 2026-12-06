import { DAY, HOUR, NOW, n0 } from '../../model/core';
import type { Bulk, Job, Result, Run, RunResult } from '../../model/jobs';
import { exploreHref } from '../../router';
import { Badge } from '../../ui';

export const runHref = (queue: string, job?: string) => `jobs/run?${new URLSearchParams({ queue, ...(job ? { job } : {}) }).toString()}`;
export const queueLogs = (queue: string) => `{service_name="tendlo-api"} | json | queue="${queue}"`;
/** The queue's logs in Explore, from an hour before its newest run (a monthly job ran days ago). */
export const queueLogsHref = (j: Job) => exploreHref('loki', queueLogs(j.queue), {}, { from: String(Math.round(Math.min(NOW - DAY, j.lastRun - HOUR))), to: 'now' });
/** One run's logs: its trace id, an hour either side (the demo's clock moves on while a page stays open). */
export const runLogsHref = (run: Run) =>
  exploreHref('loki', `{service_name="tendlo-api"} | json | trace_id="${run.trace}"`, {}, { from: String(Math.round(run.started - HOUR)), to: String(Math.round(run.started + run.ms + HOUR)) });

/** "14.0 s", "6 min 12 s", "1 h 22 min". */
export function span(ms: number): string {
  if (!ms) return '–';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  if (s < 600) return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function ResultChip({ j, r }: { j: Job; r: Result }) {
  switch (r) {
    case 'failed':
      return <Badge tone="red">{n0(j.failed)} failed</Badge>;
    case 'retried':
      return <Badge tone="orange">failed → retried OK ×{n0(j.retried)}</Badge>;
    case 'noresult':
      return <Badge tone="orange">{n0(j.noResult)} no result</Badge>;
    case 'ok':
      return <Badge tone="green">OK</Badge>;
    default:
      return <Badge>no run</Badge>;
  }
}

export function RunChip({ r }: { r: RunResult }) {
  switch (r) {
    case 'ok':
      return <Badge tone="green">OK</Badge>;
    case 'retried':
      return <Badge tone="orange">failed → retried OK</Badge>;
    case 'failed':
      return <Badge tone="red">failed</Badge>;
    case 'noresult':
      return <Badge tone="orange">no result after 1 h</Badge>;
    default:
      return <Badge tone="blue">running or waiting</Badge>;
  }
}

const BULK: Record<Bulk['status'], { text: string; tone: 'green' | 'orange' | 'red' | 'blue' }> = {
  completed: { text: 'completed', tone: 'green' },
  completed_with_errors: { text: 'completed with errors', tone: 'orange' },
  failed: { text: 'failed', tone: 'red' },
  running: { text: 'running', tone: 'blue' },
};
export const BulkChip = ({ status }: { status: Bulk['status'] }) => <Badge tone={BULK[status].tone}>{BULK[status].text}</Badge>;
export const processed = (b: Bulk) => `${n0(b.succeeded)} / ${n0(b.total)}`;
