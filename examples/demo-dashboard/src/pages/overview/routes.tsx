import type { RouteDef } from '../../router';
import { Overview } from './Overview';

export const routes: RouteDef[] = [{ pattern: 'overview', render: () => <Overview /> }];
