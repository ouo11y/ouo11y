// The shapes of fixtures/telemetry/*.json (written by scripts/fixtures.ts).

export interface LogLine {
  t: number; // epoch ms
  labels: Record<string, string>; // service_name, level, source ('otel' | 'sentry'), …
  line: string; // logfmt
}
export interface Logs {
  generatedAt: number;
  lines: LogLine[]; // newest first
}

export interface Span {
  traceID: string;
  spanID: string;
  parentSpanID?: string;
  name: string;
  service: string;
  start: number; // epoch ms
  duration: number; // ms
  attributes?: Record<string, string | number>;
  error?: boolean;
}
export interface Traces {
  generatedAt: number;
  traces: Record<string, Span[]>;
}

export interface Series {
  name: string;
  labels: Record<string, string>;
  unit?: string;
  points: [number, number][];
}
export interface Metrics {
  generatedAt: number;
  series: Series[];
}
