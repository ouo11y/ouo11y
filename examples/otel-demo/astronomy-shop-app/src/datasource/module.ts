// The datasource nested in the Astronomy Shop app. It exists for its backend (pkg/): the
// app's pages call its resources (src/api.ts), and "Save & test" runs the backend's
// CheckHealth. It runs no dashboard queries and is configured by provisioning only.
import { DataSourcePlugin } from '@grafana/data';
import { DataSourceWithBackend } from '@grafana/runtime';

export const plugin = new DataSourcePlugin(DataSourceWithBackend);
