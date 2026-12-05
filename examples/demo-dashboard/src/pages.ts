// Every page of the Tendlo app, in sidebar order. A page is built when its folder src/pages/<path>/
// has a routes.tsx with a route for its exact path; until then it shows the gear placeholder.

export interface PageDef {
  path: string;
  title: string;
  section: string;
}

export const PAGES: PageDef[] = [
  { path: 'overview', title: 'Overview', section: '' },
  { path: 'flows', title: 'Flows', section: 'Business' },
  { path: 'features', title: 'Features', section: 'Business' },
  { path: 'invoice-audit', title: 'Money audit', section: 'Business' },
  { path: 'business-alerts', title: 'Business alerts', section: 'Business' },
  { path: 'endpoints', title: 'Endpoints', section: 'Backend' },
  { path: 'database', title: 'Database', section: 'Backend' },
  { path: 'redis', title: 'Redis', section: 'Backend' },
  { path: 'infrastructure', title: 'Infrastructure', section: 'Backend' },
  { path: 'availability', title: 'Availability', section: 'Reliability' },
  { path: 'jobs', title: 'Jobs', section: 'Apps and jobs' },
  { path: 'helper-app', title: 'Helper app', section: 'Apps and jobs' },
  { path: 'admin-web', title: 'Admin web', section: 'Apps and jobs' },
  { path: 'people', title: 'People', section: 'People' },
  { path: 'sessions', title: 'Sessions', section: 'People' },
  { path: 'access', title: 'Access & clearance', section: 'Access' },
  { path: 'settings', title: 'Settings', section: '' },
];

export const pageOf = (path: string) => PAGES.find((p) => p.path === path.split('/')[0]);
