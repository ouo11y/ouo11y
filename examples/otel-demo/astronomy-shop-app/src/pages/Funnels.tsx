// Funnels: a steps editor (pages and custom events, with the values seen in the range as
// suggestions), each step's sessions, conversion and drop-off, and the sessions that
// dropped at a step, linked to their session page.
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { PluginPage } from '@grafana/runtime';
import { Alert, Button, IconButton, Input, RadioButtonGroup, Select, useStyles2 } from '@grafana/ui';
import { useEffect, useState } from 'react';

import { type FunnelDropped, type FunnelReport, type StepSuggestions, get, query, sessionPath } from '../api';
import { ErrorAlert, FilterSelect, Loading, Toolbar, Truncated, styles, useFacets } from '../components/common';
import { dateTime, duration, pct } from '../format';
import { MAX_STEPS, type Step, formatSteps, parseSteps, stepsProblem } from '../funnel';
import { appUrl, go, msRange, setParams, useLoad, useTimeRange } from '../hooks';

const KINDS: Array<{ label: string; value: Step['kind'] }> = [
  { label: 'Page', value: 'page' },
  { label: 'Event', value: 'event' },
];

const WITHIN = [
  { label: 'Any time in the range', value: '' },
  { label: 'Within 10 min', value: String(10 * 60_000) },
  { label: 'Within 1 hour', value: String(3_600_000) },
  { label: 'Within 1 day', value: String(86_400_000) },
];

export function FunnelsPage({ params }: { params: URLSearchParams }) {
  const s = useStyles2(styles);
  const f = useStyles2(funnelStyles);
  const [range, setRange] = useTimeRange(params);
  const project = params.get('project') ?? '';
  const service = params.get('service') ?? '';
  const within = params.get('within_ms') ?? '';
  const stepsParam = params.get('steps');
  const dropped = Number(params.get('dropped') ?? 0);
  const [steps, setSteps] = useState<Step[]>(() => parseSteps(stepsParam));
  useEffect(() => setSteps(parseSteps(stepsParam)), [stepsParam]);

  const ms = msRange(range);
  const filter = { ...ms, project, service };
  const committed = formatSteps(parseSteps(stepsParam));
  const reportPath = `/funnel${query({ ...filter, steps: committed, within_ms: within })}`;
  const report = useLoad(reportPath, (signal) => get<FunnelReport>(reportPath, signal));
  const suggestPath = `/funnel/steps${query(filter)}`;
  const suggest = useLoad(suggestPath, (signal) => get<StepSuggestions>(suggestPath, signal));
  const droppedPath = dropped >= 2 ? `/funnel/dropped${query({ ...filter, steps: committed, within_ms: within, step: dropped, limit: 100 })}` : undefined;
  const drops = useLoad(droppedPath, (signal) => get<FunnelDropped>(droppedPath!, signal));

  const problem = stepsProblem(steps);
  const edited = formatSteps(steps) !== committed;
  const update = (i: number, st: Partial<Step>) => setSteps(steps.map((x, j) => (j === i ? { ...x, ...st } : x)));
  const run = () => setParams({ steps: formatSteps(steps), dropped: undefined });
  const facets = useFacets(range);

  return (
    <PluginPage subTitle="Does the checkout funnel convert, and where do shoppers drop out? Pick the steps; each step lists the sessions that stopped before it.">
      <Toolbar range={range} onRange={setRange}>
        <FilterSelect label="Project" param="project" value={project} options={facets.projects} />
        <FilterSelect label="Service" param="service" value={service} options={facets.services} />
        <Select aria-label="Within" width={26} options={WITHIN} value={within} onChange={(v) => setParams({ within_ms: v?.value ?? '' })} />
      </Toolbar>

      <div className={s.section} data-testid="steps-editor">
        <datalist id="ouo-pages">
          {suggest.data?.pages.map((p) => <option key={p.value} value={p.value} label={`${p.count} records`} />)}
        </datalist>
        <datalist id="ouo-events">
          {suggest.data?.events.map((p) => <option key={p.value} value={p.value} label={`${p.count} records`} />)}
        </datalist>
        {steps.map((st, i) => (
          <div key={i} className={f.stepRow}>
            <span className={f.stepNo}>{i + 1}</span>
            <RadioButtonGroup<Step['kind']>
              size="sm"
              value={st.kind}
              onChange={(kind) => update(i, { kind })}
              options={KINDS}
            />
            <Input
              width={40}
              value={st.value}
              list={st.kind === 'page' ? 'ouo-pages' : 'ouo-events'}
              placeholder={st.kind === 'page' ? '/path, or /prefix/* ' : 'event name'}
              onChange={(e) => update(i, { value: e.currentTarget.value })}
              onKeyDown={(e) => e.key === 'Enter' && !problem && run()}
            />
            <IconButton name="arrow-up" tooltip="Move up" disabled={i === 0} onClick={() => setSteps(swap(steps, i, i - 1))} />
            <IconButton name="arrow-down" tooltip="Move down" disabled={i === steps.length - 1} onClick={() => setSteps(swap(steps, i, i + 1))} />
            <IconButton name="trash-alt" tooltip="Remove the step" disabled={steps.length <= 2} onClick={() => setSteps(steps.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div className={f.stepRow}>
          <Button
            size="sm"
            variant="secondary"
            icon="plus"
            disabled={steps.length >= MAX_STEPS}
            onClick={() => setSteps([...steps, { kind: 'page', value: '' }])}
          >
            Add step
          </Button>
          <Button size="sm" icon="play" disabled={!!problem || !edited} onClick={run}>
            Run funnel
          </Button>
          {problem && <span className={s.warning}>{problem}</span>}
        </div>
      </div>

      <ErrorAlert title="The funnel could not be read" error={report.error} />
      <Truncated show={report.data?.truncated} what="the funnel" />
      {report.loading && !report.data && <Loading what="the funnel" />}
      {report.data && (
        <div className={s.section} data-testid="funnel">
          {report.data.steps.map((r, i) => {
            const width = report.data!.sessions > 0 ? (r.sessions / report.data!.sessions) * 100 : 0;
            return (
              <div key={i} className={f.bar}>
                <div className={f.barLabel}>
                  <strong>
                    {i + 1}. {r.label}
                  </strong>
                  <span className={s.muted}>
                    {r.sessions} sessions · {pct(r.conversion_from_first)} of step 1
                    {i > 1 && ` · ${pct(r.conversion_from_previous)} of step ${i}`}
                    {r.median_ms !== null && i > 0 && ` · median ${duration(r.median_ms)} from step 1`}
                  </span>
                </div>
                <div className={f.track}>
                  <div className={f.fill} style={{ width: `${width}%` }} />
                </div>
                {i > 0 && r.dropped_off > 0 && (
                  <Button
                    size="sm"
                    fill="text"
                    variant={dropped === i + 1 ? 'primary' : 'destructive'}
                    onClick={() => setParams({ dropped: dropped === i + 1 ? undefined : String(i + 1) })}
                  >
                    {r.dropped_off} dropped before this step
                  </Button>
                )}
              </div>
            );
          })}
          {report.data.sessions === 0 && <Alert severity="info" title="No session entered step 1 in this range." />}
        </div>
      )}

      {droppedPath && (
        <div className={s.section} data-testid="dropped">
          <h3>Sessions that reached step {dropped - 1} and not step {dropped}</h3>
          <ErrorAlert title="Dropped sessions could not be read" error={drops.error} />
          {drops.loading && !drops.data && <Loading what="dropped sessions" />}
          {drops.data && (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Entered step 1</th>
                  <th>Last step reached</th>
                  <th>Last page</th>
                  <th>Session</th>
                  {drops.data.sessions.some((d) => d.user_id) && <th>User</th>}
                </tr>
              </thead>
              <tbody>
                {drops.data.sessions.map((d) => {
                  // Dropped sessions carry no project: the filter's, else the session list's.
                  const p = project || facets.projectOf.get(d.session_id);
                  const url = p ? appUrl(sessionPath(p, d.session_id)) : undefined;
                  return (
                    <tr key={d.session_id} className={url ? s.clickable : undefined} onClick={() => url && go(url)}>
                      <td>{dateTime(Date.parse(d.entered_at))}</td>
                      <td>{dateTime(Date.parse(d.last_step_at))}</td>
                      <td>{d.last_path}</td>
                      <td className={s.mono}>{d.session_id}</td>
                      {drops.data!.sessions.some((x) => x.user_id) && <td>{d.user_id}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {drops.data && drops.data.total > drops.data.sessions.length && (
            <p className={s.muted}>
              {drops.data.sessions.length} of {drops.data.total} shown.
            </p>
          )}
        </div>
      )}
    </PluginPage>
  );
}

function swap<T>(xs: T[], i: number, j: number): T[] {
  const out = [...xs];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

const funnelStyles = (theme: GrafanaTheme2) => ({
  stepRow: css({ display: 'flex', gap: theme.spacing(1), alignItems: 'center', marginBottom: theme.spacing(1) }),
  stepNo: css({ width: 20, textAlign: 'right', color: theme.colors.text.secondary }),
  bar: css({ marginBottom: theme.spacing(1.5) }),
  barLabel: css({ display: 'flex', gap: theme.spacing(1), alignItems: 'baseline', flexWrap: 'wrap', marginBottom: theme.spacing(0.5) }),
  track: css({ height: 22, background: theme.colors.background.secondary, borderRadius: theme.shape.radius.default }),
  fill: css({ height: '100%', background: theme.colors.primary.main, borderRadius: theme.shape.radius.default, minWidth: 2 }),
});
