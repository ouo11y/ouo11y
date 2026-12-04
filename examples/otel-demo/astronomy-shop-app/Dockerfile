# Grafana 13.2.5 with the Astronomy Shop app baked in: the shop's own Grafana, like a
# client's (README.md). examples/otel-demo/scripts/shop.sh builds it and the shop serves it
# at http://localhost:8080/grafana/.
#
#   docker build -t astronomy-shop-grafana:local examples/otel-demo/astronomy-shop-app
#
# The plugin goes to /var/lib/grafana-plugins, not /var/lib/grafana/plugins: a data volume
# on /var/lib/grafana would hide what the image ships.

# --- frontend: the app and the nested datasource into dist/ ---
FROM node:24-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run typecheck && npm test && npm run build:frontend

# --- backend: the datasource's Go binary, for the image's own platform ---
FROM --platform=$BUILDPLATFORM golang:1.26.5-alpine AS go
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY pkg ./pkg
RUN go vet ./pkg/... && go test ./pkg/...
# Grafana runs <executable>_<os>_<arch> from the datasource plugin.json's directory.
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w" \
    -o /out/gpx_astronomy-shop-datasource_${TARGETOS}_${TARGETARCH} ./pkg

# --- runtime ---
FROM grafana/grafana:13.2.5
COPY --from=web --chown=grafana:root /src/dist /var/lib/grafana-plugins/astronomy-shop-app
COPY --from=go --chown=grafana:root /out/ /var/lib/grafana-plugins/astronomy-shop-app/datasource/
COPY --chown=grafana:root provisioning/apps.yaml /etc/grafana/provisioning/plugins/astronomy-shop-app.yaml
COPY --chown=grafana:root provisioning/datasources.yaml /etc/grafana/provisioning/datasources/astronomy-shop.yaml
ENV GF_PATHS_PLUGINS=/var/lib/grafana-plugins \
    GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=astronomy-shop-app,astronomy-shop-datasource \
    GF_USERS_HOME_PAGE=/a/astronomy-shop-app/overview \
    GF_USERS_DEFAULT_THEME=dark \
    MUNINN_READ_TOKEN=mrt_dev_0000000000000000
