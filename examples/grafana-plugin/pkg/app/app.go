// Package app is the demo plugin's backend: resource endpoints over the ouo-go readers.
// The frontend talks to nothing else; Loki, Tempo and Muninn are reached from here only.
//
// Access model (ADR-0025 leaves it to the client): plain Grafana roles. Every signed-in
// user with the Viewer role sees sessions, funnels, health, vitals and replays; who the
// user behind a session is (enduser.id, user.*, client.address) is shown to Editors and
// Admins only and cleared with ouo-go's redact package for everyone else.
package app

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

// Settings is the app's jsonData as far as the backend reads it. The frontend reads
// tempoDatasourceUid from the same object for its Explore links.
type Settings struct {
	LokiURL      string `json:"lokiUrl"`
	TempoURL     string `json:"tempoUrl"`
	MuninnURL    string `json:"muninnUrl"`
	MuninnTenant string `json:"muninnTenant"`
}

// App is one plugin instance (one Grafana org).
type App struct {
	backend.CallResourceHandler
	loki   *ouogo.Loki
	tempo  *ouogo.Tempo
	muninn *ouogo.Muninn
	now    func() time.Time
}

// NewApp builds an instance from the app settings Grafana passes; a settings change
// makes a new instance.
func NewApp(_ context.Context, s backend.AppInstanceSettings) (instancemgmt.Instance, error) {
	var cfg Settings
	if len(s.JSONData) > 0 {
		if err := json.Unmarshal(s.JSONData, &cfg); err != nil {
			return nil, fmt.Errorf("plugin settings: %w", err)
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
	a.CallResourceHandler = httpadapter.New(mux)
	return a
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
