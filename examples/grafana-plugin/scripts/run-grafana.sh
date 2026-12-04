#!/usr/bin/env bash
# Runs a Grafana with this plugin next to an ouo-env (deploy/envs/ouo-env), joined to the
# env's compose network so the backend reaches loki:3100, tempo:3200 and muninn:3400. The
# env's own Grafana is left alone. Build first: npm run build.
#
#   scripts/run-grafana.sh <env> [port]   start (default port 3990): http://localhost:<port>, admin / testing567
#   scripts/run-grafana.sh <env> --stop   remove the container
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
root="$(cd "$here/../.." && pwd)"
env="${1:?usage: run-grafana.sh <env> [port|--stop]}"
name="ouo-demo-app-grafana-$env"
if [[ "${2:-}" == "--stop" ]]; then
  docker rm -f "$name" >/dev/null && echo "removed $name"
  exit 0
fi
port="${2:-3990}"
[[ -x "$here/dist/gpx_ouo11y-demo-app_linux_$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')" ]] || { echo "build first: npm run build" >&2; exit 1; }
network="$(docker network ls --format '{{.Name}}' | grep -x "ouo-${env}_default" || true)"
[[ -n "$network" ]] || { echo "no network ouo-${env}_default: is the env up? (deploy/envs/ouo-env ls)" >&2; exit 1; }
image="$(grep -m1 -o 'grafana/grafana:[0-9.]*' "$root/deploy/compose/compose.yaml")"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --network "$network" -p "127.0.0.1:$port:3000" \
  --label "ouo.env=$env" \
  -e GF_SECURITY_ADMIN_PASSWORD=testing567 \
  -e GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=ouo11y-demo-app \
  -e GF_LOG_FILTERS=plugin.ouo11y-demo-app:debug \
  -e "MUNINN_READ_TOKEN=${OUO_MUNINN_READ_TOKEN:-mrt_dev_0000000000000000}" \
  -v "$here/dist:/var/lib/grafana/plugins/ouo11y-demo-app:ro" \
  -v "$here/provisioning:/etc/grafana/provisioning/plugins:ro" \
  -v "$root/deploy/compose/grafana/provisioning/datasources:/etc/grafana/provisioning/datasources:ro" \
  "$image" >/dev/null
for _ in $(seq 60); do
  if curl -fsS "http://localhost:$port/api/health" >/dev/null 2>&1; then
    echo "Grafana with ouo11y-demo-app: http://localhost:$port/a/ouo11y-demo-app/sessions (admin / testing567)"
    exit 0
  fi
  sleep 1
done
echo "Grafana did not answer; docker logs $name" >&2
exit 1
