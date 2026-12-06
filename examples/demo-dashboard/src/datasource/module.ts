import { createElement, type ChangeEvent } from 'react';
import {
  DataSourceApi,
  DataSourcePlugin,
  FieldType,
  createDataFrame,
  type DataFrame,
  type DataQuery,
  type DataQueryRequest,
  type DataQueryResponse,
  type DataSourceInstanceSettings,
  type QueryEditorProps,
} from '@grafana/data';
import { RadioButtonGroup, Stack, TextArea } from '@grafana/ui';
import { DATASOURCE, fixture } from '../constants';
import { shiftTimes } from '../shift';
import { apiTrace } from './apitrace';
import type { LogLine, Logs, Metrics, Span, Traces } from './types';

// The Tendlo demo's datasource. Explore asks it what Loki, Tempo, Mimir or the Sentry bridge would
// be asked, and it answers from the JSON fixtures the app ships (fixtures/telemetry/). It knows
// enough of each language to answer the app's own links: a log stream selector with line and
// field filters, a trace id or a TraceQL condition, a metric name.

export type Kind = 'logs' | 'traces' | 'metrics' | 'events';
export interface TendloQuery extends DataQuery {
  queryType?: Kind;
  expr?: string;
  name?: string;
}

const load = <T extends { generatedAt: number }>(p: string) => fixture<T>(`telemetry/${p}`).then((f) => shiftTimes(f));
let logs: Promise<Logs> | undefined;
let traces: Promise<Traces> | undefined;
let metrics: Promise<Metrics> | undefined;

/* ---------- Logs: {label="v", label=~"re"} |= "text" != "text" | json | field >= value ---------- */

type Cond = (l: LogLine) => boolean;

function logQuery(expr: string): Cond[] {
  const conds: Cond[] = [];
  // The stream selector, also inside a metric query: sum(count_over_time({…} [1h])).
  const sel = expr.match(/\{([^}]*)\}/);
  if (sel) {
    for (const m of sel[1]!.matchAll(/([\w.]+)\s*(=~|!=|=)\s*"([^"]*)"/g)) {
      const [, k, op, v] = m as unknown as [string, string, string, string];
      const re = new RegExp(`^(?:${v})$`);
      conds.push((l) => {
        const x = l.labels[k!] ?? '';
        return op === '=' ? x === v : op === '!=' ? x !== v : re.test(x);
      });
    }
  }
  const rest = sel ? expr.slice(sel.index! + sel[0].length) : expr;
  for (const m of rest.matchAll(/(\|=|!=|\|~)\s*"([^"]*)"/g)) {
    const [, op, v] = m as unknown as [string, string, string];
    conds.push(op === '|=' ? (l) => l.line.includes(v!) : op === '!=' ? (l) => !l.line.includes(v!) : (l) => new RegExp(v!).test(l.line));
  }
  for (const m of rest.matchAll(/\|\s*([a-z_][\w.]*)\s*(>=|<=|!=|=~|=|>|<)\s*("[^"]*"|[\w.]+)/g)) {
    const [, k, op, raw] = m as unknown as [string, string, string, string];
    if (k === 'json' || k === 'logfmt') continue;
    const v = raw!.replace(/^"|"$/g, '');
    conds.push((l) => {
      const x = field(l, k!);
      if (x === undefined) return false;
      const a = Number(x);
      const b = Number(v);
      const num = !Number.isNaN(a) && !Number.isNaN(b);
      switch (op) {
        case '=': return x === v;
        case '!=': return x !== v;
        case '=~': return new RegExp(`^(?:${v})$`).test(x);
        case '>=': return num && a >= b;
        case '<=': return num && a <= b;
        case '>': return num && a > b;
        default: return num && a < b;
      }
    });
  }
  return conds;
}

// A field of a logfmt line (key=value or key="value"), else a label.
function field(l: LogLine, k: string): string | undefined {
  const m = l.line.match(new RegExp(`(?:^|\\s)${k.replace('.', '\\.')}=("([^"]*)"|\\S+)`));
  if (m) return m[2] ?? m[1];
  return l.labels[k];
}

function logsFrame(lines: LogLine[], refId: string): DataFrame {
  return createDataFrame({
    refId,
    meta: { preferredVisualisationType: 'logs', type: 'log-lines' as never },
    fields: [
      { name: 'timestamp', type: FieldType.time, values: lines.map((l) => l.t) },
      { name: 'body', type: FieldType.string, values: lines.map((l) => l.line) },
      { name: 'severity', type: FieldType.string, values: lines.map((l) => l.labels.level ?? 'info') },
      { name: 'id', type: FieldType.string, values: lines.map((l, i) => `${l.t}_${i}`) },
      { name: 'labels', type: FieldType.other, values: lines.map((l) => l.labels) },
      {
        name: 'traceID',
        type: FieldType.string,
        values: lines.map((l) => l.line.match(/trace_id=([0-9a-f]{16,32})/)?.[1] ?? ''),
        config: { links: [{ title: 'Trace', url: '', internal: { datasourceUid: DATASOURCE.uid, datasourceName: 'Tendlo demo', query: { refId: 'A', queryType: 'traces', expr: '${__value.raw}' } } }] },
      },
    ],
  });
}

/* ---------- Traces: a trace id, or a TraceQL search ---------- */

function traceFrame(spans: Span[], refId: string): DataFrame {
  return createDataFrame({
    refId,
    meta: { preferredVisualisationType: 'trace' },
    fields: [
      { name: 'traceID', type: FieldType.string, values: spans.map((s) => s.traceID) },
      { name: 'spanID', type: FieldType.string, values: spans.map((s) => s.spanID) },
      { name: 'parentSpanID', type: FieldType.string, values: spans.map((s) => s.parentSpanID ?? '') },
      { name: 'operationName', type: FieldType.string, values: spans.map((s) => s.name) },
      { name: 'serviceName', type: FieldType.string, values: spans.map((s) => s.service) },
      { name: 'serviceTags', type: FieldType.other, values: spans.map((s) => [{ key: 'service.name', value: s.service }]) },
      { name: 'startTime', type: FieldType.number, values: spans.map((s) => s.start) },
      { name: 'duration', type: FieldType.number, values: spans.map((s) => s.duration) },
      { name: 'tags', type: FieldType.other, values: spans.map((s) => Object.entries(s.attributes ?? {}).map(([key, value]) => ({ key, value }))) },
      { name: 'statusCode', type: FieldType.number, values: spans.map((s) => (s.error ? 2 : 0)) },
    ],
  });
}

// TraceQL, as far as the app's links use it: every "quoted value" must appear in the trace (a span
// name, a service, an attribute value).
function searchFrame(all: Traces['traces'], expr: string, refId: string): DataFrame {
  const wants = [...expr.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
  const hits = Object.entries(all)
    .filter(([, spans]) => wants.every((w) => spans.some((s) => s.name.includes(w) || s.service === w || Object.values(s.attributes ?? {}).some((v) => String(v) === w))))
    .slice(0, 50);
  const root = (spans: Span[]) => spans.find((s) => !s.parentSpanID) ?? spans[0]!;
  return createDataFrame({
    refId,
    meta: { preferredVisualisationType: 'table' },
    fields: [
      {
        name: 'Trace ID',
        type: FieldType.string,
        values: hits.map(([id]) => id),
        config: {
          links: [{ title: 'Open trace', url: '', internal: { datasourceUid: DATASOURCE.uid, datasourceName: 'Tendlo demo', query: { refId: 'A', queryType: 'traces', expr: '${__value.raw}' } } }],
        },
      },
      { name: 'Start time', type: FieldType.time, values: hits.map(([, s]) => root(s).start) },
      { name: 'Service', type: FieldType.string, values: hits.map(([, s]) => root(s).service) },
      { name: 'Name', type: FieldType.string, values: hits.map(([, s]) => root(s).name) },
      { name: 'Duration', type: FieldType.number, values: hits.map(([, s]) => root(s).duration), config: { unit: 'ms' } },
    ],
  });
}

/** A request that has only its access-log line (the Endpoints pages' rows): its trace, from that line. */
async function fromLog(id: string): Promise<Span[] | undefined> {
  logs ??= load<Logs>('logs.json');
  const l = (await logs).lines.find((x) => x.line.includes(`trace_id=${id}`));
  const route = l && field(l, 'route');
  if (!l || !route) return undefined;
  const full = l.line.match(/trace_id=([0-9a-f]{32})/)?.[1] ?? id;
  return apiTrace(full, l.t, field(l, 'method') ?? 'GET', route, Number(field(l, 'status') ?? 200), Number(field(l, 'duration_ms') ?? 0));
}

/** A TraceQL search on one route also finds the requests that have only their log line. */
async function routeTraces(expr: string, kept: Traces['traces']): Promise<Traces['traces']> {
  const route = expr.match(/span\.http\.route\s*=\s*"([^"]*)"/)?.[1];
  if (!route) return {};
  logs ??= load<Logs>('logs.json');
  const out: Traces['traces'] = {};
  for (const l of (await logs).lines) {
    const id = l.line.match(/trace_id=([0-9a-f]{32})/)?.[1];
    if (!id || kept[id] || field(l, 'route') !== route) continue;
    out[id] = apiTrace(id, l.t, field(l, 'method') ?? 'GET', route, Number(field(l, 'status') ?? 200), Number(field(l, 'duration_ms') ?? 0));
    if (Object.keys(out).length >= 50) break;
  }
  return out;
}

/* ---------- Metrics: every series whose metric name the expression names, minus those
   a label matcher (host_name="app-2") rules out ---------- */

const matchers = (expr: string) => [...expr.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1]!, m[2]!] as const);

function metricFrames(m: Metrics, expr: string, refId: string): DataFrame[] {
  const want = matchers(expr);
  return m.series
    .filter((s) => new RegExp(`\\b${s.name}(?:_bucket|_count|_sum)?\\b`).test(expr))
    .filter((s) => want.every(([k, v]) => s.labels[k] === undefined || s.labels[k] === v))
    .map((s) =>
      createDataFrame({
        refId,
        name: s.name,
        fields: [
          { name: 'Time', type: FieldType.time, values: s.points.map((p) => p[0]) },
          { name: 'Value', type: FieldType.number, values: s.points.map((p) => p[1]), labels: s.labels, config: { unit: s.unit } },
        ],
      }),
    );
}

export class TendloDatasource extends DataSourceApi<TendloQuery> {
  constructor(settings: DataSourceInstanceSettings) {
    super(settings);
  }

  async query(req: DataQueryRequest<TendloQuery>): Promise<DataQueryResponse> {
    const from = req.range.from.valueOf();
    const to = req.range.to.valueOf();
    const data: DataFrame[] = [];
    for (const q of req.targets) {
      if (q.hide) continue;
      const expr = (q.expr ?? '').trim();
      const kind = q.queryType ?? 'logs';
      if (kind === 'traces') {
        traces ??= load<Traces>('traces.json');
        const t = await traces;
        const id = expr.toLowerCase();
        if (/^[0-9a-f]{16,32}$/.test(id)) {
          const spans = t.traces[id] ?? Object.entries(t.traces).find(([k]) => k.startsWith(id) || id.startsWith(k))?.[1] ?? (await fromLog(id));
          if (spans) data.push(traceFrame(spans, q.refId));
        } else data.push(searchFrame({ ...t.traces, ...(await routeTraces(expr, t.traces)) }, expr, q.refId));
      } else if (kind === 'metrics') {
        metrics ??= load<Metrics>('metrics.json');
        data.push(...metricFrames(await metrics, expr, q.refId));
      } else {
        logs ??= load<Logs>('logs.json');
        const conds = logQuery(expr);
        const src = kind === 'events' ? 'sentry' : 'otel';
        const lines = (await logs).lines.filter((l) => (l.labels.source ?? 'otel') === src && l.t >= from && l.t <= to && conds.every((c) => c(l)));
        data.push(logsFrame(lines.slice(0, 1000), q.refId));
      }
    }
    return { data };
  }

  async testDatasource() {
    return { status: 'success', message: 'The Tendlo demo answers from the JSON fixtures.' };
  }

  getDefaultQuery(): Partial<TendloQuery> {
    return { queryType: 'logs', expr: '{service_name="tendlo-api"}' };
  }
}

const KINDS = [
  { label: 'Logs', value: 'logs' },
  { label: 'Traces', value: 'traces' },
  { label: 'Metrics', value: 'metrics' },
  { label: 'Sentry events', value: 'events' },
] as const;

function QueryEditor({ query, onChange, onRunQuery }: QueryEditorProps<TendloDatasource, TendloQuery>) {
  return createElement(
    Stack,
    { direction: 'column', gap: 1 },
    createElement(RadioButtonGroup<Kind>, { options: KINDS.map((k) => ({ ...k })), value: query.queryType ?? 'logs', onChange: (v: Kind) => { onChange({ ...query, queryType: v }); onRunQuery(); } }),
    createElement(TextArea, {
      rows: 2,
      value: query.expr ?? '',
      placeholder: 'LogQL, a trace id or TraceQL, or a metric',
      onChange: (e: ChangeEvent<HTMLTextAreaElement>) => onChange({ ...query, expr: e.currentTarget.value }),
      onBlur: onRunQuery,
      style: { fontFamily: 'monospace' },
    }),
  );
}

const ConfigEditor = () => createElement('p', null, 'Nothing to configure: the Tendlo demo reads the JSON fixtures the app ships.');

export const plugin = new DataSourcePlugin<TendloDatasource, TendloQuery>(TendloDatasource).setQueryEditor(QueryEditor).setConfigEditor(ConfigEditor);
