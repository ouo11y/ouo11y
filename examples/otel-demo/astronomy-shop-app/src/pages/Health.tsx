// Session health (ADR-0004): each session that started in the range is healthy, errored or
// crashed. Totals, then the share of each over the range's slices, per service or release.
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { PluginPage } from '@grafana/runtime';
import { RadioButtonGroup, useStyles2, useTheme2 } from '@grafana/ui';

import { type HealthAnswer, get, query } from '../api';
import { ErrorAlert, FilterSelect, Loading, Tile, Toolbar, Truncated, distinct, styles, useFacets } from '../components/common';
import { dateTime, pct } from '../format';
import { type Counts, type GroupBy, groupRows, share } from '../health';
import { msRange, setParams, useLoad, useTimeRange } from '../hooks';

export function HealthPage({ params }: { params: URLSearchParams }) {
  const s = useStyles2(styles);
  const h = useStyles2(healthStyles);
  const [range, setRange] = useTimeRange(params);
  const project = params.get('project') ?? '';
  const service = params.get('service') ?? '';
  const release = params.get('release') ?? '';
  const by = (params.get('by') as GroupBy) || 'service';
  const facets = useFacets(range);
  const path = `/health${query({ ...msRange(range), project, service, release })}`;
  const { data, error, loading } = useLoad(path, (signal) => get<HealthAnswer>(path, signal));
  const t = data?.totals;
  const rows = data ? groupRows(data, by) : [];
  const releases = distinct((data?.buckets ?? []).map((b) => b.service_version));

  return (
    <PluginPage subTitle="How many shopping sessions end healthy, with an error a shopper saw, or in a crash? In total, over time, by app or by release.">
      <Toolbar range={range} onRange={setRange}>
        <FilterSelect label="Project" param="project" value={project} options={facets.projects} />
        <FilterSelect label="Service" param="service" value={service} options={facets.services} />
        <FilterSelect label="Release" param="release" value={release} options={releases} />
      </Toolbar>
      <ErrorAlert title="Session health could not be read" error={error} />
      <Truncated show={data?.truncated} what="session health" />
      {loading && !data && <Loading what="session health" />}
      {data && t && (
        <>
          <div className={s.tiles} data-testid="health-totals">
            <Tile label="Sessions started" value={t.total} />
            <Tile label="Healthy" value={pct(t.healthy_pct)} sub={`${t.healthy} sessions`} tone="success" />
            <Tile label="Errored" value={pct(t.errored_pct)} sub={`${t.errored} sessions`} tone={t.errored ? 'warning' : undefined} />
            <Tile label="Crashed" value={pct(t.crashed_pct)} sub={`${t.crashed} sessions`} tone={t.crashed ? 'error' : undefined} />
          </div>
          <div className={s.toolbar}>
            <RadioButtonGroup
              size="sm"
              value={by}
              onChange={(v) => setParams({ by: v })}
              options={[
                { label: 'All', value: 'all' },
                { label: 'By service', value: 'service' },
                { label: 'By release', value: 'release' },
              ]}
            />
            <Legend />
          </div>
          <table className={`${s.table} ${s.section}`} data-testid="health-chart">
            <thead>
              <tr>
                <th>{by === 'release' ? 'Service and release' : by === 'service' ? 'Service' : ''}</th>
                <th className="num">Sessions</th>
                <th className="num">Healthy</th>
                <th className="num">Errored</th>
                <th className="num">Crashed</th>
                <th>
                  {data.series.length > 0 && `${dateTime(Date.parse(data.series[0].from))} → ${dateTime(Date.parse(data.series[data.series.length - 1].to))}`}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>{r.key}</td>
                  <td className="num">{r.whole.total}</td>
                  <td className={`num ${s.success}`}>{pct(share(r.whole.healthy, r.whole))}</td>
                  <td className={`num ${r.whole.errored ? s.warning : ''}`}>{pct(share(r.whole.errored, r.whole))}</td>
                  <td className={`num ${r.whole.crashed ? s.error : ''}`}>{pct(share(r.whole.crashed, r.whole))}</td>
                  <td className={h.chartCell}>
                    <div className={h.chart}>
                      {r.slices.map((c, i) => (
                        <SliceBar key={i} c={c} title={`${dateTime(Date.parse(data.series[i].from))}: ${c.total} sessions`} />
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className={s.muted}>
                    No session started in this range.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </>
      )}
    </PluginPage>
  );
}

/** One slice: a column split into healthy, errored and crashed shares; empty when no session. */
function SliceBar({ c, title }: { c: Counts; title: string }) {
  const h = useStyles2(healthStyles);
  const theme = useTheme2();
  if (c.total === 0) {
    return <div className={h.slice} title={`${title}`} />;
  }
  return (
    <div className={h.slice} title={`${title}: ${c.healthy} healthy, ${c.errored} errored, ${c.crashed} crashed`}>
      <div style={{ height: `${share(c.crashed, c)}%`, background: theme.colors.error.main }} />
      <div style={{ height: `${share(c.errored, c)}%`, background: theme.colors.warning.main }} />
      <div style={{ height: `${share(c.healthy, c)}%`, background: theme.colors.success.main }} />
    </div>
  );
}

function Legend() {
  const theme = useTheme2();
  const h = useStyles2(healthStyles);
  return (
    <div className={h.legend}>
      {[
        ['Healthy', theme.colors.success.main],
        ['Errored', theme.colors.warning.main],
        ['Crashed', theme.colors.error.main],
      ].map(([label, color]) => (
        <span key={label}>
          <span className={h.swatch} style={{ background: color }} /> {label}
        </span>
      ))}
    </div>
  );
}

const healthStyles = (theme: GrafanaTheme2) => ({
  chartCell: css({ width: '45%', minWidth: 240 }),
  chart: css({ display: 'flex', gap: 2, height: 36, alignItems: 'stretch' }),
  slice: css({
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    background: theme.colors.background.secondary,
    borderRadius: 2,
    overflow: 'hidden',
  }),
  legend: css({ display: 'flex', gap: theme.spacing(2), color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
  swatch: css({ display: 'inline-block', width: 10, height: 10, borderRadius: 2, verticalAlign: 'middle' }),
});
