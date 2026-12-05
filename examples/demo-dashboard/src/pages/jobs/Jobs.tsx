import { useState } from 'react';
import { dayHm, n0 } from '../../synthetic/core';
import { JOBS, lastRunOf, resultOf, runsOf, type Job } from '../../synthetic/jobs';
import { A, exploreHref } from '../../router';
import { Badge, PageHeader, Panel, usePager } from '../../ui';
import { Ext, Radio } from '../kit-apps';
import { BulkChip, ResultChip, processed, queueLogs, runHref, span } from './parts';

type JobFilter = 'design' | 'failing' | 'noresult' | 'idle' | 'all';
type QueueFilter = 'user' | 'backlog' | 'all';

const failing = (j: Job) => j.failed > 0 || j.retried > 0 || (j.bulk?.failed ?? 0) > 0;
const JOB_FILTERS: Record<JobFilter, { label: string; title: string; test: (j: Job) => boolean; empty: string }> = {
  design: { label: 'Design’s ten', title: 'The ten crons and batches of the design', test: (j) => !!j.flow && JOBS.indexOf(j) < 10, empty: 'No design job.' },
  failing: { label: 'Failing', title: 'A failed attempt or a failed bulk item', test: failing, empty: 'No job failed.' },
  noresult: { label: 'No result', title: 'Jobs that neither completed nor failed within an hour', test: (j) => j.noResult > 0, empty: 'Every job has a result.' },
  idle: { label: 'No run', title: 'Queues that ran nothing in the last 24 hours', test: (j) => j.runs24 === 0, empty: 'Every queue ran.' },
  all: { label: 'All', title: 'Every queue', test: () => true, empty: 'No queue.' },
};
const backlog = (j: Job) => j.waiting + j.delayed + j.active + j.failedKept > 0;
const QUEUE_FILTERS: Record<QueueFilter, { label: string; title: string; test: (j: Job) => boolean }> = {
  user: { label: 'User-facing', title: 'Queues that carry work a person waits for', test: (j) => !!j.userFacing },
  backlog: { label: 'Holding jobs', title: 'Queues with a waiting, delayed, active or failed job now', test: backlog },
  all: { label: 'All', title: 'Every queue', test: () => true },
};

function JobLine({ j }: { j: Job }) {
  const last = lastRunOf(j);
  return (
    <tr>
      <td>
        <A to={runHref(j.queue)} className="mono">{j.queue}</A>
        {j.design && <span className="muted"> · {j.design}</span>}
      </td>
      <td>{j.flow ?? '–'}</td>
      <td>{j.schedule}</td>
      <td><A to={runHref(j.queue, runsOf(j)[0]!.id)}>{dayHm(last)}</A></td>
      <td><ResultChip j={j} r={resultOf(j)} /></td>
      <td>
        {j.bulk ? (
          <span>
            {processed(j.bulk)} {j.bulk.failed > 0 && <Badge tone="red">{n0(j.bulk.failed)} failed</Badge>} {j.bulk.status !== 'completed' && <BulkChip status={j.bulk.status} />}
          </span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="num">{n0(j.runs24)}</td>
      <td className="num">{j.failed + j.retried > 0 ? <Badge tone="red">{n0(j.failed * 3 + j.retried)}</Badge> : 0}</td>
      <td>{span(j.p95)}</td>
      <td className="muted">{j.source === 'audit' ? 'job_audit' : 'metrics'}</td>
      <td><Ext to={exploreHref('loki', queueLogs(j.queue))} label="G" title="The queue's logs" /></td>
    </tr>
  );
}

export function Jobs() {
  const [jf, setJf] = useState<JobFilter>('design');
  const [qf, setQf] = useState<QueueFilter>('user');
  const jobs = JOBS.filter(JOB_FILTERS[jf].test);
  const queues = JOBS.filter(QUEUE_FILTERS[qf].test);
  const jp = usePager(jobs, 20);
  const qp = usePager(queues, 20);
  return (
    <div className="page">
      <PageHeader title="Jobs" sub="Is every cron and batch running, and did each run process everything it should have? Times are Berlin." />
      <Panel title="Jobs" sub="production · last 24 hours">
        <Radio
          value={jf}
          onChange={(v) => { setJf(v); jp.reset(); }}
          options={(Object.keys(JOB_FILTERS) as JobFilter[]).map((k) => ({ value: k, title: JOB_FILTERS[k].title, label: `${JOB_FILTERS[k].label} ${JOBS.filter(JOB_FILTERS[k].test).length}` }))}
        />
        {jobs.length === 0 ? (
          <p className="muted small">{JOB_FILTERS[jf].empty}</p>
        ) : (
          <table className="t">
            <thead>
              <tr>
                <th>Job (BullMQ queue)</th>
                <th>Flow</th>
                <th>Schedule</th>
                <th>Last run</th>
                <th>Result</th>
                <th>Processed / expected</th>
                <th className="num">Runs</th>
                <th className="num">Failed attempts</th>
                <th>p95</th>
                <th>Source</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {jp.shown.map((j) => (
                <JobLine key={j.queue} j={j} />
              ))}
            </tbody>
          </table>
        )}
        {jp.pager}
        <p className="muted small">
          Last run opens that run. Runs: jobs in the last 24 hours by job_audit, one per job however often it was retried; a <i>metrics</i> row counts attempts by
          BullMQ’s metrics. A batch shows its newest run’s processed / expected, even when it ran before the range.
        </p>
      </Panel>
      <Panel title="Queues" sub="waiting now · failed attempts, last 24 hours">
        <Radio
          value={qf}
          onChange={(v) => { setQf(v); qp.reset(); }}
          options={(Object.keys(QUEUE_FILTERS) as QueueFilter[]).map((k) => ({ value: k, title: QUEUE_FILTERS[k].title, label: `${QUEUE_FILTERS[k].label} ${JOBS.filter(QUEUE_FILTERS[k].test).length}` }))}
        />
        <table className="t">
          <thead>
            <tr>
              <th>Queue</th>
              <th className="num">Waiting</th>
              <th className="num">Delayed</th>
              <th className="num">Active</th>
              <th>Oldest</th>
              <th className="num">Failed (kept)</th>
              <th className="num">Failed attempts</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {qp.shown.map((j) => (
              <tr key={j.queue}>
                <td><A to={runHref(j.queue)} className="mono">{j.queue}</A></td>
                <td className="num">{n0(j.waiting)}</td>
                <td className="num">{n0(j.delayed)}</td>
                <td className="num">{n0(j.active)}</td>
                <td>{j.waiting + j.delayed ? span((j.delayed ? 9 : 0.4) * 3_600_000) : '—'}</td>
                <td className="num">{j.failedKept > 0 ? <Badge tone="orange">{n0(j.failedKept)}</Badge> : 0}</td>
                <td className="num">{j.failed + j.retried > 0 ? <Badge tone="red">{n0(j.failed * 3 + j.retried)}</Badge> : 0}</td>
                <td><Ext to={exploreHref('mimir', `sum by (status) (rate(bullmq_job_attempts_total{queue="${j.queue}"}[5m]))`)} label="G" title="Attempts by status" /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {qp.pager}
        <p className="muted small">
          Waiting, delayed, active and failed (kept) are BullMQ’s counts in Redis now. Failed (kept) is what BullMQ still holds, not a rate. Delayed in send-match-offers
          and helper-onboarding-steps is by design: each job waits for its next stage.
        </p>
      </Panel>
    </div>
  );
}
