import { useState } from 'react';
import { HOUR, MIN, day, dayHm, hms, month, lastMonth, n0 } from '../../synthetic/core';
import { detailOf, jobOf, lastRunOf, resultOf, runsOf, type Run, type RunResult } from '../../synthetic/jobs';
import { SESSIONS } from '../../synthetic/sessions';
import { A, exploreHref } from '../../router';
import { Building, PageHeader, Panel, useClearance, usePager } from '../../ui';
import { Radio, StatTiles, type TileTone } from '../kit-apps';
import { BulkChip, ResultChip, RunChip, processed, queueLogs, runHref, span } from './parts';

const CONFIRM_ALL = SESSIONS.find((s) => s.replay === 'admin-confirm-all')!;
const traceHref = (t: string, name: string, ms: number) => exploreHref('tempo', t, { view: 'trace', name, ms: String(Math.round(ms)) });

type F = 'all' | RunResult;
const FILTERS: { value: F; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'ok', label: 'OK' },
  { value: 'retried', label: 'Retried OK' },
  { value: 'failed', label: 'Failed' },
  { value: 'noresult', label: 'No result' },
];

function RunsTable({ queue, runs, cur }: { queue: string; runs: Run[]; cur: string }) {
  const [f, setF] = useState<F>('all');
  const shown = runs.filter((r) => f === 'all' || r.result === f);
  const { shown: page, pager } = usePager(shown, 20);
  return (
    <>
      <Radio value={f} onChange={setF} options={FILTERS.map((x) => ({ value: x.value, label: `${x.label} ${x.value === 'all' ? runs.length : runs.filter((r) => r.result === x.value).length}` }))} />
      <table className="t">
        <thead>
          <tr>
            <th>Started</th>
            <th>Job id</th>
            <th className="num">Attempts</th>
            <th>Duration</th>
            <th>Result</th>
            <th>Error</th>
            <th>Trace</th>
          </tr>
        </thead>
        <tbody>
          {page.map((r) => (
            <tr key={r.id} style={r.id === cur ? { background: 'var(--bg-hover)' } : undefined}>
              <td><A to={runHref(queue, r.id)}>{dayHm(r.started)}</A></td>
              <td className="mono">{r.id}{r.id === cur && <span className="muted"> · shown above</span>}</td>
              <td className="num">{r.attempts}</td>
              <td>{span(r.ms)}</td>
              <td><RunChip r={r.result} /></td>
              <td className="ellip red" style={{ maxWidth: 300 }}>{r.error ?? ''}</td>
              <td><A to={traceHref(r.trace, `process ${queue}`, r.ms || 1000)} className="mono">{r.trace.slice(0, 8)}</A></td>
            </tr>
          ))}
        </tbody>
      </table>
      {pager}
    </>
  );
}

export function JobRun({ queue, job }: { queue: string; job?: string }) {
  const level = useClearance();
  const j = jobOf(queue);
  if (!j) return <Building title={queue ? `Job ${queue}` : 'Job run'} what="No BullMQ queue has this name. Open a job from the Jobs table." />;
  const runs = runsOf(j);
  const run = runs.find((r) => r.id === job) ?? runs[0]!;
  const d = detailOf(j, run);
  const res = resultOf(j);
  const tone: TileTone = res === 'failed' ? 'bad' : res === 'ok' ? 'good' : res === 'none' ? 'quiet' : 'warn';
  const scope = j.bulk?.scope === 'last month' ? ` · ${month(lastMonth)}` : j.bulk?.scope === 'month' ? ` · ${month(run.started)}` : '';
  return (
    <div className="page">
      <PageHeader title={j.queue} sub={j.summary ?? 'What happened in one run of this job, and did it process everything?'} />
      <div className="runhead">
        <span className="eyebrow">JOB RUN{j.flow ? ` · ${j.flow}` : ''}{j.design ? ` · design ${j.design}` : ' · not in the design'}</span>
        <h2>{j.title ?? j.queue}{scope} · {dayHm(run.started)}</h2>
        <span style={{ flex: 1 }} />
        {level >= 2 && <A to={traceHref(run.trace, `process ${j.queue}`, run.ms || 1000)}>Trace ↗</A>}
      </div>

      <Panel title="This job" sub="production · every run in the last 24 hours">
        <StatTiles
          tiles={[
            { title: 'Last run', value: hms(lastRunOf(j)).slice(0, 5), lines: [`${day(lastRunOf(j))} · ${j.schedule}`], tone: 'info' },
            { title: j.source === 'audit' ? 'Runs' : 'Attempts', value: n0(j.runs24), lines: [`${n0(Math.max(0, j.runs24 - j.failed - j.retried - j.noResult))} OK${j.retried ? `, ${j.retried} after a retry` : ''}${j.failed ? `, ${j.failed} failed` : ''}${j.noResult ? `, ${j.noResult} no result` : ''} · ${j.source === 'audit' ? 'job_audit' : 'metrics'}`], tone: 'quiet' },
            { title: 'Result', value: <ResultChip j={j} r={res} />, lines: [`${n0(j.failed * 3 + j.retried)} failed attempts`], tone },
            { title: 'p95 duration', value: span(j.p95), lines: ['completed runs'], tone: 'quiet' },
            { title: 'In the queue now', value: n0(j.waiting + j.active), lines: [`${n0(j.delayed)} delayed · ${n0(j.failedKept)} failed kept`], tone: j.waiting + j.active > 10 ? 'warn' : 'quiet' },
          ]}
        />
      </Panel>

      {level < 2 ? (
        <Panel title="Runs need c2">
          <p className="muted small">A run is a row: its job id, its trace, its log lines and the person who started it. c1 sees the job’s counts above.</p>
        </Panel>
      ) : (
        <>
          <Panel title="Run" sub={`job ${run.id}`}>
            <StatTiles
              tiles={
                j.bulk
                  ? [
                      { title: 'Expected', value: n0(j.bulk.total), lines: [`items · ${j.bulk.scope}`], tone: 'info' },
                      { title: 'Processed', value: processed(j.bulk), lines: [<BulkChip key="b" status={j.bulk.status} />], tone: j.bulk.succeeded === j.bulk.total ? 'good' : 'warn' },
                      { title: 'Failed', value: n0(j.bulk.failed), lines: [j.bulk.failed ? (j.error ?? '').split(':')[0] : 'no item failed'], tone: j.bulk.failed ? 'bad' : 'good' },
                      { title: 'Duration', value: span(run.ms), lines: [`${hms(run.started)} – ${hms(run.started + run.ms)}`], tone: 'quiet' },
                      { title: 'Triggered by', value: run.by, lines: [j.endpoint ?? j.schedule], tone: 'quiet' },
                    ]
                  : [
                      { title: 'Result', value: <RunChip r={run.result} />, lines: [run.error ?? 'no error'], tone: run.result === 'ok' ? 'good' : run.result === 'failed' ? 'bad' : 'warn' },
                      { title: 'Attempts failed', value: String(run.result === 'failed' ? 3 : run.result === 'retried' ? 1 : 0), lines: ['of at most 3, backoff 30 s'], tone: 'quiet' },
                      { title: 'Duration', value: span(run.ms), lines: [run.ms ? `${hms(run.started)} – ${hms(run.started + run.ms)}` : 'still waiting'], tone: 'quiet' },
                      { title: 'Started by', value: run.by, lines: [j.schedule], tone: 'quiet' },
                    ]
              }
            />
          </Panel>

          <div className="two">
            <Panel title="Timeline" sub="Berlin · what job_audit, the bulk run and the trace recorded">
              <table className="t">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>What happened</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {d.lines.map((t, i) => (
                    <tr key={i}>
                      <td className="mono">{hms(t.at)}{t.to ? ` – ${hms(t.to)}` : ''}</td>
                      <td className={`wrap ${t.tone === 'bad' ? 'red' : t.tone === 'good' ? 'green' : ''}`}>{t.text}</td>
                      <td className="muted">{t.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
            <Panel title="Trace and logs">
              <table className="t kv">
                <tbody>
                  <tr>
                    <td>Trace</td>
                    <td><A to={traceHref(run.trace, `process ${j.queue}`, run.ms || 1000)} className="mono">{run.trace}</A>{d.children > 0 && <span className="muted"> · {d.children} chunk spans</span>}</td>
                  </tr>
                  <tr>
                    <td>Logs of this run</td>
                    <td><A to={exploreHref('loki', `{service_name="tendlo-api"} | json | trace_id="${run.trace}"`)}>Explore ↗</A></td>
                  </tr>
                  <tr>
                    <td>All logs of the queue</td>
                    <td><A to={exploreHref('loki', queueLogs(j.queue))}>Explore ↗</A></td>
                  </tr>
                </tbody>
              </table>
              <div className="logs">
                {d.logs.map((l, i) => (
                  <div key={i} className={l.level === 'error' ? 'bad' : undefined}>
                    <span className="ts">{hms(l.at)}</span> <b>{l.level}</b> <span className="ts">{l.logger}</span> {l.msg}
                  </div>
                ))}
              </div>
              {level < 3 && <p className="muted small">Emails and IP addresses in messages are masked below c3.</p>}
            </Panel>
          </div>

          <Panel title="Errors" sub="failed attempts, failed bulk items and error log lines, ids folded">
            {d.errors.length === 0 ? (
              <p className="muted small">No error in this run.</p>
            ) : (
              <table className="t">
                <thead>
                  <tr>
                    <th>Error</th>
                    <th className="num">Count</th>
                    <th>From</th>
                  </tr>
                </thead>
                <tbody>
                  {d.errors.map((e) => (
                    <tr key={e.from}>
                      <td className="mono red">{e.message}</td>
                      <td className="num">{n0(e.count)}</td>
                      <td>{e.from}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          {j.queue === 'send-match-offers' && (
            <Panel title="Stuck request" sub="now, not the page's range · Postgres match requests">
              <p className="small">
                Oldest open request: <A to="people">client 40817</A>, open since {dayHm(run.started - 13 * 24 * HOUR - 40 * MIN)}, stage 4, 26 offers sent.{' '}
                <span className="muted">187 requests open, 94 of them over 10 days (business alert 7 fires above 50).</span>
              </p>
            </Panel>
          )}

          <Panel title="Runs" sub={`the newest ${runs.length} jobs by job_audit, newest first`}>
            <RunsTable queue={j.queue} runs={runs} cur={run.id} />
          </Panel>

          {j.endpoint && (
            <Panel title="Endpoint">
              <p className="small">
                A run starts with{' '}
                <A to={`endpoints/route?r=${encodeURIComponent(j.endpoint)}`}>{j.endpoint}</A> from the admin web
                {j.queue === 'confirm-all-months' && (
                  <>
                    {' '}· the newest one was <A to={`sessions/replay/${CONFIRM_ALL.id}`}>recorded in a staff session ▷</A>
                  </>
                )}
                .
              </p>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
