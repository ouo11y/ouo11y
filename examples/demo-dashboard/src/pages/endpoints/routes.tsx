import type { RouteDef } from '../../router';
import { Endpoint } from './Endpoint';
import { Endpoints } from './Endpoints';
import { Releases } from './Releases';

export const routes: RouteDef[] = [
  { pattern: 'endpoints', render: () => <Endpoints /> },
  { pattern: 'endpoints/route', crumb: (_p, r) => r.query.get('r') ?? 'Route', render: (_p, r) => <Endpoint key={r.query.get('r') ?? ''} r={r.query.get('r') ?? ''} /> },
  { pattern: 'endpoints/releases', crumb: () => 'Backend releases', render: () => <Releases /> },
];
