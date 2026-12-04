// Builds the Go backend (pkg/, the nested datasource) into dist/datasource/ for the
// platforms Grafana runs it on: gpx_astronomy-shop-datasource_linux_{amd64,arm64}. Runs after
// webpack, which keeps these files when it cleans dist/. Uses the local Go toolchain when there is one, else the
// golang image matching go.mod (the module has no replace: ouo-go comes from the proxy).
//
//   node scripts/build-backend.mjs
//   OUO_BACKEND_PLATFORMS=linux/arm64 node scripts/build-backend.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const plugin = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { executable } = JSON.parse(fs.readFileSync(path.join(plugin, 'src/datasource/plugin.json'), 'utf8'));
const goVersion = /^go (\S+)$/m.exec(fs.readFileSync(path.join(plugin, 'go.mod'), 'utf8'))[1];
const platforms = (process.env.OUO_BACKEND_PLATFORMS ?? 'linux/amd64,linux/arm64')
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean);
const hasGo = spawnSync('go', ['version'], { stdio: 'ignore' }).status === 0;

for (const p of platforms) {
  const [goos, goarch] = p.split('/');
  const out = `dist/datasource/${executable}_${goos}_${goarch}`;
  const args = ['build', '-trimpath', '-ldflags', '-s -w', '-o', out, './pkg'];
  const env = { CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch };
  console.log(`backend: ${out}${hasGo ? '' : ` (in golang:${goVersion})`}`);
  if (hasGo) {
    execFileSync('go', args, { cwd: plugin, stdio: 'inherit', env: { ...process.env, ...env } });
    continue;
  }
  // Module and build caches in a host directory per user, kept between builds. Rootless
  // Docker (the CI runners) maps container root to this user; elsewhere run as this user
  // so dist/ stays ours.
  const cache = path.join(os.tmpdir(), `ouo-go-cache-${process.getuid()}`);
  fs.mkdirSync(path.join(cache, 'mod'), { recursive: true });
  fs.mkdirSync(path.join(cache, 'build'), { recursive: true });
  const rootless = /rootless/.test(execFileSync('docker', ['info', '--format', '{{json .SecurityOptions}}'], { encoding: 'utf8' }));
  const user = rootless ? [] : ['-u', `${process.getuid()}:${process.getgid()}`];
  execFileSync(
    'docker',
    [
      'run', '--rm', '-v', `${plugin}:/src`, '-v', `${cache}:/gocache`, '-w', '/src', ...user,
      '-e', 'GOMODCACHE=/gocache/mod', '-e', 'GOCACHE=/gocache/build', '-e', 'GOFLAGS=-buildvcs=false',
      ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      `golang:${goVersion}`, 'go', ...args,
    ],
    { stdio: 'inherit' }
  );
}
