// Pieces every page uses: the toolbar with the time range and filters, alerts, tables.
import { css } from '@emotion/css';
import type { GrafanaTheme2, SelectableValue, TimeRange } from '@grafana/data';
import { Alert, LoadingPlaceholder, Select, TimeRangePicker, useStyles2 } from '@grafana/ui';
import type { ReactNode } from 'react';

import { type SessionList, get, query } from '../api';
import { msRange, setParams, useLoad } from '../hooks';

export function Toolbar({ range, onRange, children }: { range: TimeRange; onRange: (r: TimeRange) => void; children?: ReactNode }) {
  const s = useStyles2(styles);
  const shift = (dir: -1 | 1) => {
    const span = range.to.valueOf() - range.from.valueOf();
    const from = range.from.valueOf() + dir * span;
    setParams({ from: String(from), to: String(from + span) });
  };
  return (
    <div className={s.toolbar}>
      <div className={s.filters}>{children}</div>
      <TimeRangePicker
        value={range}
        onChange={onRange}
        onChangeTimeZone={() => {}}
        onMoveBackward={() => shift(-1)}
        onMoveForward={() => shift(1)}
        onZoom={() => {
          const span = range.to.valueOf() - range.from.valueOf();
          setParams({ from: String(range.from.valueOf() - span / 2), to: String(range.to.valueOf() + span / 2) });
        }}
      />
    </div>
  );
}

/** A filter kept in the URL, with "All" as the empty value. */
export function FilterSelect({ label, param, value, options }: { label: string; param: string; value: string; options: string[] }) {
  const opts: Array<SelectableValue<string>> = [{ label: `All ${label}s`, value: '' }, ...options.map((o) => ({ label: o, value: o }))];
  if (value && !options.includes(value)) {
    opts.push({ label: value, value });
  }
  return (
    <Select
      aria-label={label}
      width={28}
      prefix={`${label}:`}
      options={opts}
      value={value}
      onChange={(v) => setParams({ [param]: v?.value ?? '' })}
    />
  );
}

export function Loading({ what }: { what: string }) {
  return <LoadingPlaceholder text={`Loading ${what}…`} />;
}

export function ErrorAlert({ title, error }: { title: string; error?: string }) {
  if (!error) {
    return null;
  }
  return (
    <Alert severity="error" title={title}>
      {error}
    </Alert>
  );
}

export function Truncated({ show, what }: { show?: boolean; what: string }) {
  if (!show) {
    return null;
  }
  return (
    <Alert severity="info" title="Partial answer">
      The read hit its record limit: {what} covers part of the range. Narrow the time range for a complete answer.
    </Alert>
  );
}

/** Distinct non-empty values, sorted. */
export const distinct = (vs: Array<string | undefined>) => [...new Set(vs.filter((v): v is string => !!v))].sort();

export const styles = (theme: GrafanaTheme2) => ({
  toolbar: css({
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: theme.spacing(1),
    flexWrap: 'wrap',
    marginBottom: theme.spacing(2),
  }),
  filters: css({ display: 'flex', gap: theme.spacing(1), flexWrap: 'wrap', alignItems: 'center' }),
  table: css({
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: theme.typography.bodySmall.fontSize,
    'th, td': { padding: theme.spacing(0.75, 1), textAlign: 'left', borderBottom: `1px solid ${theme.colors.border.weak}` },
    th: { color: theme.colors.text.secondary, fontWeight: theme.typography.fontWeightMedium, whiteSpace: 'nowrap' },
    'td.num, th.num': { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  }),
  clickable: css({ cursor: 'pointer', '&:hover': { background: theme.colors.action.hover } }),
  selected: css({ background: theme.colors.action.selected }),
  error: css({ color: theme.colors.error.text }),
  warning: css({ color: theme.colors.warning.text }),
  success: css({ color: theme.colors.success.text }),
  muted: css({ color: theme.colors.text.secondary }),
  mono: css({ fontFamily: theme.typography.fontFamilyMonospace }),
  section: css({ marginBottom: theme.spacing(3) }),
  tiles: css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
    gap: theme.spacing(1.5),
    marginBottom: theme.spacing(2),
  }),
  tile: css({
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    padding: theme.spacing(1.5),
    background: theme.colors.background.secondary,
  }),
  tileValue: css({ fontSize: theme.typography.h3.fontSize, fontWeight: theme.typography.fontWeightMedium }),
  tileLabel: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
});

export function Tile({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'error' | 'warning' | 'success' }) {
  const s = useStyles2(styles);
  return (
    <div className={s.tile}>
      <div className={s.tileLabel}>{label}</div>
      <div className={`${s.tileValue} ${tone ? s[tone] : ''}`}>{value}</div>
      {sub && <div className={s.tileLabel}>{sub}</div>}
    </div>
  );
}

/**
 * The projects and services with sessions in the range, for the filters of the pages that
 * read aggregates (ouo-go has no label-values reader; the session list is one read), and
 * each listed session's project, for links from answers that carry only a session id.
 */
export function useFacets(range: TimeRange): { projects: string[]; services: string[]; projectOf: Map<string, string> } {
  const path = `/sessions${query({ ...msRange(range), limit: 1000 })}`;
  const { data } = useLoad(path, (signal) => get<SessionList>(path, signal));
  const sessions = data?.sessions ?? [];
  return {
    projects: distinct(sessions.map((x) => x.project)),
    services: distinct(sessions.map((x) => x.service)),
    projectOf: new Map(sessions.map((x) => [x.id, x.project])),
  };
}
