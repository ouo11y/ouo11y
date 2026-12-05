import type { RouteDef } from '../../router';
import { PrefixBull } from './PrefixBull';
import { Redis } from './Redis';

export const routes: RouteDef[] = [
  { pattern: 'redis', render: () => <Redis /> },
  { pattern: 'redis/prefixes/bull', crumb: () => 'bull:*', render: () => <PrefixBull /> },
];
