import type { RouteDef } from '../../router';
import { JobRun } from './JobRun';
import { Jobs } from './Jobs';

export const routes: RouteDef[] = [
  { pattern: 'jobs', render: () => <Jobs /> },
  {
    pattern: 'jobs/run',
    crumb: () => 'Job run',
    render: (_p, r) => <JobRun queue={r.query.get('queue') ?? ''} job={r.query.get('job') ?? undefined} />,
  },
];
