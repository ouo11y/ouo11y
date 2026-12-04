package app

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	ouogo "github.com/ouo11y/ouo11y/libs/ouo-go"
	"github.com/ouo11y/ouo11y/libs/ouo-go/redact"
)

// sessions lists sessions newest first, of one project or all. The page filters by
// service itself, from the services in the list.
func (a *App) sessions(w http.ResponseWriter, r *http.Request) {
	tr, err := timeRange(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	limit, err := intParam(r, "limit")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	out, err := a.loki.ListSessions(r.Context(), ouogo.SessionQuery{TimeRange: tr, Project: r.URL.Query().Get("project"), Limit: limit})
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if out.Sessions == nil {
		out.Sessions = []ouogo.Session{}
	}
	if !seesIdentity(r) {
		redact.Sessions(out.Sessions, redact.Identity)
	}
	writeJSON(w, out)
}

// SessionDetail is everything the session page shows. A part that could not be read
// leaves its error and an empty value; the events are the session, so they must read.
type SessionDetail struct {
	ouogo.SessionEvents
	Vitals       *ouogo.SessionVitals  `json:"vitals"`
	VitalsError  string                `json:"vitals_error,omitempty"`
	Traces       []ouogo.Trace         `json:"traces"`
	TracesError  string                `json:"traces_error,omitempty"`
	Replays      []ouogo.ReplaySummary `json:"replays"`
	ReplaysError string                `json:"replays_error,omitempty"`
}

func (a *App) session(w http.ResponseWriter, r *http.Request) {
	tr, err := timeRange(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	project, id := r.PathValue("project"), r.PathValue("session")
	ev, err := a.loki.SessionEvents(r.Context(), project, id, tr)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	out := SessionDetail{SessionEvents: *ev, Traces: []ouogo.Trace{}, Replays: []ouogo.ReplaySummary{}}
	var wg sync.WaitGroup
	wg.Go(func() {
		v, err := a.loki.SessionVitals(r.Context(), project, id, tr)
		out.Vitals, out.VitalsError = v, public(r, err)
	})
	wg.Go(func() {
		t, err := a.tempo.SessionTraces(r.Context(), id, ouogo.TraceWindow(ev.Session))
		if t != nil {
			out.Traces = t
		}
		out.TracesError = public(r, err)
	})
	wg.Go(func() {
		rs, err := a.muninn.ListReplays(r.Context(), project, id)
		if rs != nil {
			out.Replays = rs
		}
		out.ReplaysError = public(r, err)
	})
	wg.Wait()
	if !seesIdentity(r) {
		redact.Session(&out.Session, redact.Identity)
		redact.Events(out.Events, redact.Identity)
	}
	writeJSON(w, out)
}

func (a *App) manifest(w http.ResponseWriter, r *http.Request) {
	m, err := a.muninn.Manifest(r.Context(), r.PathValue("project"), r.PathValue("session"), r.PathValue("replay"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if !seesIdentity(r) {
		redact.Manifest(m, redact.Identity)
	}
	writeJSON(w, m)
}

func (a *App) chunk(w http.ResponseWriter, r *http.Request) {
	seq, err := strconv.ParseInt(r.PathValue("seq"), 10, 64)
	if err != nil {
		writeErr(w, r, &ouogo.BadRequestError{Msg: "sequence must be an integer"})
		return
	}
	c, err := a.muninn.Chunk(r.Context(), r.PathValue("project"), r.PathValue("session"), r.PathValue("replay"), r.PathValue("stream"), seq)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	w.Header().Set("X-Ouo-Replay-Format", c.Format)
	w.Header().Set("Cache-Control", "no-store")
	// gzip'd when the browser accepts it: Muninn.Chunk hands the body over decompressed.
	ouogo.ServeChunk(w, r, c)
}

// funnelQuery reads steps ("page:/,page:/product/*,event:add_to_cart"), within_ms, the
// time range and the filters.
func funnelQuery(r *http.Request) (ouogo.FunnelQuery, error) {
	tr, err := timeRange(r)
	if err != nil {
		return ouogo.FunnelQuery{}, err
	}
	steps, err := ouogo.ParseFunnelSteps(r.URL.Query().Get("steps"))
	if err != nil {
		return ouogo.FunnelQuery{}, err
	}
	within, err := intParam(r, "within_ms")
	if err != nil {
		return ouogo.FunnelQuery{}, err
	}
	return ouogo.FunnelQuery{TimeRange: tr, Steps: steps, Within: time.Duration(within) * time.Millisecond, Filters: filters(r)}, nil
}

func (a *App) funnel(w http.ResponseWriter, r *http.Request) {
	q, err := funnelQuery(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	out, err := a.loki.Funnel(r.Context(), q)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, out)
}

func (a *App) funnelDropped(w http.ResponseWriter, r *http.Request) {
	q, err := funnelQuery(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var step, offset, limit int
	for _, p := range []struct {
		name string
		dst  *int
	}{{"step", &step}, {"offset", &offset}, {"limit", &limit}} {
		if *p.dst, err = intParam(r, p.name); err != nil {
			writeErr(w, r, err)
			return
		}
	}
	out, err := a.loki.FunnelDropped(r.Context(), q, step, offset, limit)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if !seesIdentity(r) {
		for i := range out.Sessions {
			out.Sessions[i].User = ""
		}
	}
	writeJSON(w, out)
}

func (a *App) funnelSteps(w http.ResponseWriter, r *http.Request) {
	tr, err := timeRange(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	out, err := a.loki.FunnelSteps(r.Context(), filters(r), tr, r.URL.Query().Get("q"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, out)
}

// HealthPoint is session health over one slice of the range.
type HealthPoint struct {
	From   time.Time          `json:"from"`
	To     time.Time          `json:"to"`
	Totals ouogo.HealthBucket `json:"totals"`
	// Buckets are per platform, service and version, for a chart by service or release.
	Buckets   []ouogo.HealthBucket `json:"buckets"`
	Truncated bool                 `json:"truncated"`
}

// HealthAnswer is the whole range by service and version, and the range in slices.
type HealthAnswer struct {
	*ouogo.HealthStats
	Series []HealthPoint `json:"series"`
}

// healthSlices bounds the over-time chart; healthParallel the Loki reads in flight.
const (
	healthSlices   = 48
	healthParallel = 4
)

// health answers Loki.Health for the range and for each of `slices` (default 12) equal
// slices of it. A session belongs to the slice it started in, as in the whole range.
func (a *App) health(w http.ResponseWriter, r *http.Request) {
	tr, err := timeRange(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	n, err := intParam(r, "slices")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if n == 0 {
		n = 12
	}
	if n < 1 || n > healthSlices {
		writeErr(w, r, &ouogo.BadRequestError{Msg: "slices must be between 1 and " + strconv.Itoa(healthSlices)})
		return
	}
	f := filters(r)
	all, err := a.loki.Health(r.Context(), ouogo.HealthQuery{TimeRange: tr, Filters: f})
	if err != nil {
		writeErr(w, r, err)
		return
	}
	// The whole range's answer has the resolved window; slice that.
	step := all.To.Sub(all.From) / time.Duration(n)
	series := make([]HealthPoint, n)
	errs := make([]error, n)
	sem := make(chan struct{}, healthParallel)
	var wg sync.WaitGroup
	for i := range n {
		from := all.From.Add(time.Duration(i) * step)
		// Health's window is closed at both ends: a slice stops 1 ns before the next one
		// starts, so a session that starts on a boundary is counted once.
		to := from.Add(step - time.Nanosecond)
		if i == n-1 {
			to = all.To
		}
		wg.Go(func() {
			sem <- struct{}{}
			defer func() { <-sem }()
			h, err := a.loki.Health(r.Context(), ouogo.HealthQuery{TimeRange: ouogo.TimeRange{From: from, To: to}, Filters: f})
			if err != nil {
				errs[i] = err
				return
			}
			series[i] = HealthPoint{From: from, To: to, Totals: h.Totals, Buckets: h.Buckets, Truncated: h.Truncated}
		})
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			writeErr(w, r, err)
			return
		}
	}
	writeJSON(w, HealthAnswer{HealthStats: all, Series: series})
}
