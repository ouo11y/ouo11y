// Package plugin is the Astronomy Shop app's backend: the nested datasource
// astronomy-shop-datasource. Every page reads through its resource endpoints, which sit on
// the ouo-go readers; Loki, Tempo and Muninn are reached from here only.
//
// It is a datasource, not an app backend, like the other clients' plugins:
// Grafana forwards the signed-in user's identity-provider tokens only to a datasource with
// jsonData.oauthPassThru (project/kb/plugin/idp-tokens), so a sign-in with clearance later
// changes this package, not the shape of the plugin.
//
// Access model (ADR-0025 leaves it to the client): plain Grafana roles. Every signed-in
// user with the Viewer role sees sessions, funnels, health, vitals and replays; who the
// user behind a session is (enduser.id, user.*, client.address) is shown to Editors and
// Admins only and cleared with ouo-go's redact package for everyone else.
package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/backend/resource/httpadapter"

	ouogo "github.com/ouo11y/ouo11y/libs/ouo-go"
)

// DatasourceID is src/datasource/plugin.json's id.
const DatasourceID = "astronomy-shop-datasource"

// Settings is the datasource's jsonData (provisioning/datasources.yaml).
type Settings struct {
	LokiURL      string `json:"lokiUrl"`
	TempoURL     string `json:"tempoUrl"`
	MuninnURL    string `json:"muninnUrl"`
	MuninnTenant string `json:"muninnTenant"`
	MimirURL     string `json:"mimirUrl"`
	FlagdURL     string `json:"flagdUrl"`
	// Project is the shop's ouo project id.
	Project string `json:"project"`
}

// App is one datasource instance. Grafana proxies /api/datasources/uid/<uid>/resources/*
// to it with the signed-in user.
type App struct {
	backend.CallResourceHandler
	loki   *ouogo.Loki
	tempo  *ouogo.Tempo
	muninn *ouogo.Muninn
	// lokiMetrics and mimir answer the instant metric queries of the business numbers (shop.go).
	lokiMetrics *metricsClient
	mimir       *metricsClient
	flagdURL    string
	httpc       *http.Client // Mimir, Loki metric queries and flagd
	project     string
	now         func() time.Time
}

// NewDatasource builds an instance from the settings Grafana passes; a settings change
// makes a new instance.
func NewDatasource(_ context.Context, s backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
	var cfg Settings
	if len(s.JSONData) > 0 {
		if err := json.Unmarshal(s.JSONData, &cfg); err != nil {
			return nil, fmt.Errorf("datasource settings: %w", err)
		}
	}
	return New(cfg, s.DecryptedSecureJSONData["muninnReadToken"], s.DecryptedSecureJSONData["tempoToken"]), nil
}

// New builds the backend from settings. Empty URLs default to the compose stack's
// service names, so the app works in an ouo-env without settings.
func New(cfg Settings, muninnReadToken, tempoToken string) *App {
	def := func(v, d string) string {
		if v == "" {
			return d
		}
		return v
	}
	a := &App{
		now:   time.Now,
		loki:  &ouogo.Loki{URL: def(cfg.LokiURL, "http://loki:3100"), HTTP: &http.Client{Timeout: 60 * time.Second}},
		tempo: &ouogo.Tempo{URL: def(cfg.TempoURL, "http://tempo:3200"), Token: tempoToken},
		muninn: &ouogo.Muninn{
			URL:       def(cfg.MuninnURL, "http://muninn:3400"),
			Tenant:    def(cfg.MuninnTenant, "anonymous"),
			ReadToken: muninnReadToken,
		},
	}
	metrics := &http.Client{Timeout: 60 * time.Second}
	a.httpc = metrics
	a.lokiMetrics = &metricsClient{name: "Loki", url: a.loki.URL, path: "/loki/api/v1/query", http: metrics}
	a.mimir = &metricsClient{name: "Mimir", url: def(cfg.MimirURL, "http://mimir:9009/prometheus"), path: "/api/v1/query", http: metrics, sem: make(chan struct{}, 3)}
	a.flagdURL = def(cfg.FlagdURL, "http://flagd:8016")
	a.project = def(cfg.Project, "demo")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /me", a.me)
	mux.HandleFunc("GET /sessions", a.sessions)
	mux.HandleFunc("GET /sessions/{project}/{session}", a.session)
	mux.HandleFunc("GET /sessions/{project}/{session}/replays/{replay}", a.manifest)
	mux.HandleFunc("GET /sessions/{project}/{session}/replays/{replay}/streams/{stream}/chunks/{seq}", a.chunk)
	mux.HandleFunc("GET /funnel", a.funnel)
	mux.HandleFunc("GET /funnel/dropped", a.funnelDropped)
	mux.HandleFunc("GET /funnel/steps", a.funnelSteps)
	mux.HandleFunc("GET /health", a.health)
	mux.HandleFunc("GET /vitals", a.vitals)
	mux.HandleFunc("GET /shop", a.shop)
	mux.HandleFunc("GET /paths", a.paths)
	a.CallResourceHandler = httpadapter.New(mux)
	return a
}

// CheckHealth answers "Save & test": the stores the pages read must answer.
func (a *App) CheckHealth(ctx context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	for _, st := range []struct{ name, url string }{
		// Not Loki's /ready: a single-binary Loki 3.7 can stay "Pattern Ingester not ready"
		// for hours while it answers queries.
		{"Loki", a.loki.URL + "/loki/api/v1/labels?since=5m"},
		{"Tempo", a.tempo.URL + "/ready"},
		{"Muninn", a.muninn.URL + "/ready"},
		// Mimir's /ready has the same trap as Loki's.
		{"Mimir", a.mimir.url + "/api/v1/status/buildinfo"},
	} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, st.url, nil)
		if err != nil {
			return nil, err
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: st.name + " is not reachable"}, nil
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: fmt.Sprintf("%s answered %d", st.name, res.StatusCode)}, nil
		}
	}
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "Loki, Tempo, Muninn and Mimir answer. The Astronomy Shop pages read through this datasource."}, nil
}

// seesIdentity: the user behind a session is shown to Editors and Admins.
func seesIdentity(r *http.Request) bool {
	u := backend.UserFromContext(r.Context())
	return u != nil && (u.Role == "Editor" || u.Role == "Admin")
}

func (a *App) me(w http.ResponseWriter, r *http.Request) {
	role := ""
	if u := backend.UserFromContext(r.Context()); u != nil {
		role = u.Role
	}
	writeJSON(w, map[string]any{"role": role, "identity": seesIdentity(r)})
}

// timeRange reads from and to, in ms since the epoch; absent means the last 24 hours.
func timeRange(r *http.Request) (ouogo.TimeRange, error) {
	var tr ouogo.TimeRange
	for _, p := range []struct {
		name string
		dst  *time.Time
	}{{"from", &tr.From}, {"to", &tr.To}} {
		v := r.URL.Query().Get(p.name)
		if v == "" {
			continue
		}
		ms, err := strconv.ParseInt(v, 10, 64)
		if err != nil || ms <= 0 {
			return tr, &ouogo.BadRequestError{Msg: p.name + " must be milliseconds since the epoch"}
		}
		*p.dst = time.UnixMilli(ms)
	}
	return tr, nil
}

// filters reads the project, service and release filters; ouo-go validates them.
func filters(r *http.Request) ouogo.Filters {
	q := r.URL.Query()
	return ouogo.Filters{Project: q.Get("project"), Service: q.Get("service"), Release: q.Get("release")}
}

// intParam reads an optional integer query parameter.
func intParam(r *http.Request, name string) (int, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, &ouogo.BadRequestError{Msg: name + " must be an integer"}
	}
	return n, nil
}

// The same rules as ouo-go's own checks, for the LogQL this plugin writes itself (vitals).
var (
	reProject = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	reValue   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$`)
)

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	// no-store: a role change takes effect at once.
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

// writeErr answers a short message; URLs, queries and store answers go to the log only.
func writeErr(w http.ResponseWriter, r *http.Request, err error) {
	status, msg := http.StatusInternalServerError, "internal error"
	var bad *ouogo.BadRequestError
	var be *ouogo.BackendError
	switch {
	case errors.Is(err, ouogo.ErrNotFound):
		status, msg = http.StatusNotFound, "not found"
	case errors.As(err, &bad):
		status, msg = http.StatusBadRequest, bad.Msg
	case errors.As(err, &be):
		status, msg = http.StatusBadGateway, be.Public()
	}
	if status >= 500 {
		logErr(r, err)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// public is the message a page may show for a part of an answer that failed.
func public(r *http.Request, err error) string {
	if err == nil {
		return ""
	}
	logErr(r, err)
	var be *ouogo.BackendError
	if errors.As(err, &be) {
		return be.Public()
	}
	var bad *ouogo.BadRequestError
	if errors.As(err, &bad) {
		return bad.Msg
	}
	return "could not be read"
}

func logErr(r *http.Request, err error) {
	log.DefaultLogger.FromContext(r.Context()).Error("resource request failed", "path", r.URL.Path, "error", err.Error())
}
