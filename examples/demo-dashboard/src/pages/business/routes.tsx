import type { RouteDef } from '../../router';
import { featureOf } from '../../synthetic/features';
import { flowOf } from '../../synthetic/flows';
import { alertOf } from '../../synthetic/alerts';
import { AlertPage } from './Alert';
import { Alerts } from './Alerts';
import { FeaturePage } from './Feature';
import { Features } from './Features';
import { Flow } from './Flow';
import { Flows } from './Flows';

// The Business section: Flows, Features and Business alerts (the Money audit is its own folder).
export const routes: RouteDef[] = [
  { pattern: 'flows', render: () => <Flows /> },
  { pattern: 'flows/:id', crumb: (p) => { const f = flowOf(p.id!); return f ? `${f.id} ${f.title}` : p.id!; }, render: (p) => <Flow id={p.id!} /> },
  { pattern: 'features', render: (_, r) => <Features by="flow" flow={r.query.get('flow') ?? undefined} /> },
  { pattern: 'features/by-persona', render: () => <Features by="persona" /> },
  { pattern: 'features/:id', crumb: (p) => featureOf(p.id!)?.name ?? p.id!, render: (p) => <FeaturePage id={p.id!} /> },
  { pattern: 'business-alerts', render: () => <Alerts /> },
  { pattern: 'business-alerts/:n', crumb: (p) => alertOf(p.n!)?.name ?? p.n!, render: (p) => <AlertPage n={p.n!} /> },
];
