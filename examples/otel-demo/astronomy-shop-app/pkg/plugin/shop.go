package plugin

// The shop's business numbers: what the Overview and Flows pages say about orders, payments,
// confirmations and shipping, read from the shop's own telemetry (its services' logs in
// Loki, their span metrics and counters in Mimir, its feature flags in flagd) next to the
// sessions ouo-go reads. The pages turn these numbers into the order chain, the flows, the
// SLOs and the business alerts (src/shop.ts); this file only reads them.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	ouogo "github.com/ouo11y/ouo11y/libs/ouo-go"
)

// SLOWindow is the window of the error budget, not the page's time range.
const SLOWindow = 7 * 24 * time.Hour

// Web and mobile: the shop's two RUM services.
const (
	webService = "frontend-web"
	appService = "react-native-app"
)

// Flag is a feature flag of the shop's flagd that is not off.
type Flag struct {
	Key     string `json:"key"`
	Variant string `json:"variant"`
}

// ErrorGroup is one error that shoppers saw: an exception event of the web or mobile app.
type ErrorGroup struct {
	Service string  `json:"service"`
	Type    string  `json:"type"`
	Message string  `json:"message"`
	View    string  `json:"view"`
	Path    string  `json:"path"`
	Status  string  `json:"status"`
	Count   float64 `json:"count"`
}

// Endpoint is a backend endpoint's p95 over the range.
type Endpoint struct {
	Service string  `json:"service"`
	Name    string  `json:"name"`
	P95     float64 `json:"p95_ms"`
}

// Health is a session-health count of one RUM service.
type Health struct {
	Total   int `json:"total"`
	Healthy int `json:"healthy"`
	Errored int `json:"errored"`
	Crashed int `json:"crashed"`
}

// SLI is good events of all events over SLOWindow.
type SLI struct {
	Good  float64 `json:"good"`
	Total float64 `json:"total"`
}

// Shop is the answer of GET /shop. Counts are over [from, to] unless the field says
// otherwise. A part that could not be read is left zero and named in Errors.
type Shop struct {
	From int64 `json:"from"`
	To   int64 `json:"to"`

	Flags []Flag `json:"flags"`

	LiveSessions map[string]float64 `json:"live_sessions"` // by service, the 15 minutes before now
	Health       map[string]Health  `json:"health"`        // sessions started in the range, by service

	ProductViews    float64 `json:"product_views"` // product page API calls
	CartAdds        float64 `json:"cart_adds"`
	Checkouts       float64 `json:"checkouts"` // PlaceOrder calls
	CheckoutsFailed float64 `json:"checkouts_failed"`
	Orders          float64 `json:"orders"` // "order placed"
	// OrdersSettled are the orders placed until settle before to: their email and tracking id
	// had time to be recorded inside the range, so the alerts compare these with them.
	OrdersSettled    float64            `json:"orders_settled"`
	Revenue          map[string]float64 `json:"revenue"`           // charged, by currency
	Payments         float64            `json:"payments"`          // charges completed
	PaymentsDeclined float64            `json:"payments_declined"` // Charge spans in error
	Emails           float64            `json:"emails"`
	Shipped          float64            `json:"shipped"` // tracking ids created

	Calls      map[string]float64 `json:"calls"`       // server spans, by service
	SpanErrors map[string]float64 `json:"span_errors"` // server spans in error, by service
	ErrorLogs  map[string]float64 `json:"error_logs"`  // error and warning records, by shop backend service
	Slowest    []Endpoint         `json:"slowest"`     // frontend endpoints, slowest p95 first

	WebVitals  map[string]float64 `json:"web_vitals"` // p75 in ms (cls unitless), by vital
	UserErrors []ErrorGroup       `json:"user_errors"`

	SLI map[string]SLI `json:"sli"` // over SLOWindow, by SLO key (src/shop.ts)

	Errors map[string]string `json:"errors,omitempty"`
}

// metricsClient asks Loki or Prometheus (Mimir) for an instant vector. Both answer
// {data: {result: [{metric, value: [t, "v"]}]}}.
type metricsClient struct {
	name string // Loki or Mimir, for errors
	url  string // Loki root, or Mimir's Prometheus API root
	path string
	http *http.Client
	// sem, if set, bounds the queries in flight: a single-binary Mimir answers 429 "too many
	// outstanding requests" to a dozen at once.
	sem chan struct{}
}

type sample struct {
	labels map[string]string
	value  float64
}

func (c *metricsClient) query(ctx context.Context, q string, at time.Time) ([]sample, error) {
	if c.sem != nil {
		select {
		case c.sem <- struct{}{}:
			defer func() { <-c.sem }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	v := url.Values{"query": {q}, "time": {strconv.FormatInt(at.Unix(), 10)}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.url+c.path+"?"+v.Encode(), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, &ouogo.BackendError{Backend: c.name, Err: err}
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if res.StatusCode != http.StatusOK {
		return nil, &ouogo.BackendError{Backend: c.name, Err: fmt.Errorf("%d for %s: %s", res.StatusCode, q, bytes.TrimSpace(body))}
	}
	var ans struct {
		Data struct {
			Result []struct {
				Metric map[string]string `json:"metric"`
				Value  [2]any            `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &ans); err != nil {
		return nil, &ouogo.BackendError{Backend: c.name, Err: err}
	}
	out := make([]sample, 0, len(ans.Data.Result))
	for _, r := range ans.Data.Result {
		s, _ := r.Value[1].(string)
		f, err := strconv.ParseFloat(s, 64)
		if err != nil || f != f { // NaN: a quantile of nothing
			continue
		}
		out = append(out, sample{r.Metric, f})
	}
	return out, nil
}

// one is the value of a vector with at most one sample.
func one(s []sample) float64 {
	if len(s) == 0 {
		return 0
	}
	return s[0].value
}

// by maps a vector by one label.
func by(s []sample, label string) map[string]float64 {
	m := map[string]float64{}
	for _, x := range s {
		m[x.labels[label]] += x.value
	}
	return m
}

// settle is how long after an order its email and tracking id may be recorded.
const settle = time.Minute

// window reads the page's range; absent ends default to the last 24 hours.
func (a *App) window(r *http.Request) (from, to time.Time, err error) {
	tr, err := timeRange(r)
	if err != nil {
		return from, to, err
	}
	to = a.now()
	if !tr.To.IsZero() {
		to = tr.To
	}
	from = to.Add(-24 * time.Hour)
	if !tr.From.IsZero() {
		from = tr.From
	}
	if !from.Before(to) {
		return from, to, &ouogo.BadRequestError{Msg: "from must be before to"}
	}
	return from, to, nil
}

// rng is a LogQL / PromQL range covering d, at least a minute.
func rng(d time.Duration) string {
	if d < time.Minute {
		d = time.Minute
	}
	return fmt.Sprintf("[%ds]", int64(d/time.Second))
}

func (a *App) shop(w http.ResponseWriter, r *http.Request) {
	from, to, err := a.window(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, a.readShop(r.Context(), r, from, to))
}

func (a *App) readShop(ctx context.Context, r *http.Request, from, to time.Time) *Shop {
	out := &Shop{
		From: from.UnixMilli(), To: to.UnixMilli(),
		Flags: []Flag{}, LiveSessions: map[string]float64{}, Health: map[string]Health{},
		Revenue: map[string]float64{}, Calls: map[string]float64{}, SpanErrors: map[string]float64{}, ErrorLogs: map[string]float64{},
		Slowest: []Endpoint{}, WebVitals: map[string]float64{}, UserErrors: []ErrorGroup{}, SLI: map[string]SLI{},
		Errors: map[string]string{},
	}
	p := strconv.Quote(a.project)
	R := rng(to.Sub(from))
	W := rng(SLOWindow)
	rum := fmt.Sprintf(`{ouo_project_id=%s, service_name=~"%s|%s"}`, p, webService, appService)
	svc := func(s string) string { return fmt.Sprintf(`{ouo_project_id=%s, service_name=%q}`, p, s) }

	var mu sync.Mutex
	var wg sync.WaitGroup
	fail := func(part string, err error) {
		mu.Lock()
		out.Errors[part] = public(r, err)
		mu.Unlock()
	}
	// readAt runs q on c at at and hands the vector to set, under the lock; read, at to.
	readAt := func(part string, c *metricsClient, q string, at time.Time, set func([]sample)) {
		wg.Go(func() {
			s, err := c.query(ctx, q, at)
			if err != nil {
				fail(part, err)
				return
			}
			mu.Lock()
			set(s)
			mu.Unlock()
		})
	}
	read := func(part string, c *metricsClient, q string, set func([]sample)) { readAt(part, c, q, to, set) }
	addTo := func(m map[string]float64) func([]sample) {
		return func(s []sample) {
			for k, v := range by(s, "amount_currencyCode") {
				m[k] += v
			}
		}
	}
	logs, prom := a.lokiMetrics, a.mimir

	// Shoppers.
	// Live is now, whatever the page's range.
	readAt("live", logs, fmt.Sprintf(`count by (service_name) (sum by (service_name, session_id) (count_over_time(%s | session_id!="" [15m])))`, rum), a.now(),
		func(s []sample) { out.LiveSessions = by(s, "service_name") })
	for _, s := range []string{webService, appService} {
		wg.Go(func() {
			h, err := a.loki.Health(ctx, ouogo.HealthQuery{TimeRange: ouogo.TimeRange{From: from, To: to}, Filters: ouogo.Filters{Project: a.project, Service: s}})
			if err != nil {
				fail("health", err)
				return
			}
			mu.Lock()
			out.Health[s] = Health{h.Totals.Total, h.Totals.Healthy, h.Totals.Errored, h.Totals.Crashed}
			mu.Unlock()
		})
	}

	// The order chain, from the backend services' own records.
	read("chain", logs, fmt.Sprintf(`sum by (event_name) (count_over_time({ouo_project_id=%s, service_name=~"cart|email|shipping"} | event_name=~"cart.add_item|email.confirmation_sent|shipping.tracking_id.created" %s))`, p, R),
		func(s []sample) {
			m := by(s, "event_name")
			out.CartAdds, out.Emails, out.Shipped = m["cart.add_item"], m["email.confirmation_sent"], m["shipping.tracking_id.created"]
		})
	read("chain", logs, fmt.Sprintf(`sum(count_over_time(%s |= "order placed" %s))`, svc("checkout"), R),
		func(s []sample) { out.Orders = one(s) })
	if d := to.Sub(from) - settle; d > 0 {
		readAt("chain", logs, fmt.Sprintf(`sum(count_over_time(%s |= "order placed" %s))`, svc("checkout"), rng(d)), to.Add(-settle),
			func(s []sample) { out.OrdersSettled = one(s) })
	}
	// Money is units plus nanos (google.type.Money).
	paid := fmt.Sprintf(`%s |= "Transaction complete"`, svc("payment"))
	read("revenue", logs, fmt.Sprintf(`sum by (amount_currencyCode) (sum_over_time(%s | unwrap amount_units_low | __error__="" %s))`, paid, R), addTo(out.Revenue))
	read("revenue", logs, fmt.Sprintf(`sum by (amount_currencyCode) (sum_over_time(%s | unwrap amount_nanos | __error__="" %s)) / 1e9`, paid, R), addTo(out.Revenue))
	read("chain", logs, fmt.Sprintf(`sum(count_over_time(%s |= "Transaction complete" %s))`, svc("payment"), R),
		func(s []sample) { out.Payments = one(s) })
	// The shop's services only: not the RUM apps, the load generator or the collector.
	read("logs", logs, fmt.Sprintf(`sum by (service_name) (count_over_time({ouo_project_id=%s, service_name!~"%s|%s|load-generator|otelcol-contrib"} | severity_text=~"(?i)error|warn(ing)?|fatal" %s))`, p, webService, appService, R),
		func(s []sample) { out.ErrorLogs = by(s, "service_name") })

	// What shoppers saw.
	read("user_errors", logs, fmt.Sprintf(`topk(8, sum by (service_name, exception_type, exception_message, ouo_view_name, url_path, http_response_status_code) (count_over_time(%s | event_name="exception" %s)))`, rum, R),
		func(s []sample) {
			for _, x := range s {
				l := x.labels
				out.UserErrors = append(out.UserErrors, ErrorGroup{l["service_name"], l["exception_type"], l["exception_message"], l["ouo_view_name"], l["url_path"], l["http_response_status_code"], x.value})
			}
		})
	read("vitals", logs, fmt.Sprintf(`quantile_over_time(0.75, %s | event_name="browser.web_vital" | browser_web_vital_name=~"lcp|inp|cls|fcp|ttfb" | unwrap browser_web_vital_value | __error__="" %s) by (browser_web_vital_name)`, svc(webService), R),
		func(s []sample) { out.WebVitals = by(s, "browser_web_vital_name") })

	// The backend, from span metrics.
	server := `span_kind="SPAN_KIND_SERVER"`
	read("backend", prom, fmt.Sprintf(`sum by (service) (increase(traces_spanmetrics_calls_total{%s}%s))`, server, R),
		func(s []sample) { out.Calls = by(s, "service") })
	read("backend", prom, fmt.Sprintf(`sum by (service) (increase(traces_spanmetrics_calls_total{%s, status_code="STATUS_CODE_ERROR"}%s))`, server, R),
		func(s []sample) {
			out.SpanErrors = by(s, "service")
			out.PaymentsDeclined = math.Round(out.SpanErrors["payment"])
		})
	read("chain", prom, fmt.Sprintf(`sum by (status_code) (increase(traces_spanmetrics_calls_total{service="checkout", span_name="oteldemo.CheckoutService/PlaceOrder"}%s))`, R),
		func(s []sample) {
			m := by(s, "status_code")
			out.CheckoutsFailed = m["STATUS_CODE_ERROR"]
			out.Checkouts = m["STATUS_CODE_ERROR"] + m["STATUS_CODE_UNSET"] + m["STATUS_CODE_OK"]
		})
	read("chain", prom, fmt.Sprintf(`sum(increase(traces_spanmetrics_calls_total{service="frontend", span_name="GET /api/products/[productId]/index"}%s))`, R),
		func(s []sample) { out.ProductViews = one(s) })
	read("backend", prom, fmt.Sprintf(`topk(5, histogram_quantile(0.95, sum by (service, span_name, le) (increase(traces_spanmetrics_latency_bucket{service="frontend", %s, span_name=~"(GET|POST|DELETE) /.+"}%s))))`, server, R),
		func(s []sample) {
			for _, x := range s {
				out.Slowest = append(out.Slowest, Endpoint{Service: x.labels["service"], Name: x.labels["span_name"], P95: x.value * 1000})
			}
		})

	// SLIs, over SLOWindow.
	sli := func(key string, c *metricsClient, good, total string) {
		var g, t float64
		var gerr, terr error
		wg.Go(func() {
			var inner sync.WaitGroup
			inner.Go(func() { s, err := c.query(ctx, good, to); g, gerr = one(s), err })
			inner.Go(func() { s, err := c.query(ctx, total, to); t, terr = one(s), err })
			inner.Wait()
			if gerr != nil || terr != nil {
				fail("slo", firstErr(gerr, terr))
				return
			}
			mu.Lock()
			out.SLI[key] = SLI{Good: g, Total: t}
			mu.Unlock()
		})
	}
	span := func(service, name string) (string, string) {
		sel := fmt.Sprintf(`service=%q, span_name=%q`, service, name)
		return fmt.Sprintf(`sum(increase(traces_spanmetrics_calls_total{%s, status_code!="STATUS_CODE_ERROR"}%s))`, sel, W),
			fmt.Sprintf(`sum(increase(traces_spanmetrics_calls_total{%s}%s))`, sel, W)
	}
	g, t := span("checkout", "oteldemo.CheckoutService/PlaceOrder")
	sli("checkout", prom, g, t)
	g, t = span("payment", "oteldemo.PaymentService/Charge")
	sli("payment", prom, g, t)
	g, t = span("cart", "POST /oteldemo.CartService/AddItem")
	sli("cart", prom, g, t)
	pp := `service="frontend", span_name="GET /api/products/[productId]/index"`
	sli("product_page", prom,
		fmt.Sprintf(`sum(increase(traces_spanmetrics_latency_bucket{%s, le="1.024"}%s))`, pp, W),
		fmt.Sprintf(`sum(increase(traces_spanmetrics_latency_count{%s}%s))`, pp, W))
	lcp := fmt.Sprintf(`%s | event_name="browser.web_vital" | browser_web_vital_name="lcp"`, svc(webService))
	sli("lcp", logs,
		fmt.Sprintf(`sum(count_over_time(%s | browser_web_vital_rating="good" %s))`, lcp, W),
		fmt.Sprintf(`sum(count_over_time(%s %s))`, lcp, W))
	for key, s := range map[string]string{"web_sessions": webService, "app_crash_free": appService} {
		wg.Go(func() {
			h, err := a.loki.Health(ctx, ouogo.HealthQuery{TimeRange: ouogo.TimeRange{From: to.Add(-SLOWindow), To: to}, Filters: ouogo.Filters{Project: a.project, Service: s}})
			if err != nil {
				fail("slo", err)
				return
			}
			good := h.Totals.Healthy
			if key == "app_crash_free" {
				good = h.Totals.Total - h.Totals.Crashed
			}
			mu.Lock()
			out.SLI[key] = SLI{Good: float64(good), Total: float64(h.Totals.Total)}
			mu.Unlock()
		})
	}

	// Feature flags that are on: the demo's injected failures explain the numbers.
	wg.Go(func() {
		f, err := a.flags(ctx)
		if err != nil {
			fail("flags", err)
			return
		}
		mu.Lock()
		out.Flags = f
		mu.Unlock()
	})

	wg.Wait()
	if len(out.Errors) == 0 {
		out.Errors = nil
	}
	return out
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// flags asks flagd (OFREP bulk evaluation) for every flag and keeps those not off.
func (a *App) flags(ctx context.Context) ([]Flag, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.flagdURL+"/ofrep/v1/evaluate/flags", bytes.NewReader([]byte(`{"context":{}}`)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := a.httpc.Do(req)
	if err != nil {
		return nil, &ouogo.BackendError{Backend: "flagd", Err: err}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, &ouogo.BackendError{Backend: "flagd", Err: fmt.Errorf("evaluate flags: %d", res.StatusCode)}
	}
	var ans struct {
		Flags []struct {
			Key     string `json:"key"`
			Variant string `json:"variant"`
		} `json:"flags"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&ans); err != nil {
		return nil, &ouogo.BackendError{Backend: "flagd", Err: err}
	}
	out := []Flag{}
	for _, f := range ans.Flags {
		if f.Variant != "" && f.Variant != "off" {
			out = append(out, Flag{f.Key, f.Variant})
		}
	}
	return out, nil
}

// pathsLimit is the navigation records read for GET /paths: the newest, enough for the
// Sessions page's newest 500 sessions at a handful of pages each.
const pathsLimit = 5000

// Paths is the answer of GET /paths: the pages (web) or screens (app) of each session, in
// order, consecutive repeats folded.
type Paths struct {
	Paths     map[string][]string `json:"paths"`
	Truncated bool                `json:"truncated"`
}

func (a *App) paths(w http.ResponseWriter, r *http.Request) {
	from, to, err := a.window(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	q := fmt.Sprintf(`{ouo_project_id=%s, service_name=~"%s|%s"} | event_name=~"browser.navigation|ouo.screen.display" | session_id!=""`, strconv.Quote(a.project), webService, appService)
	lines, err := a.loki.QueryRange(r.Context(), q, from, to, pathsLimit, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	out := Paths{Paths: map[string][]string{}, Truncated: len(lines) >= pathsLimit}
	// The newest records (backward), which QueryRange returns oldest first.
	for _, line := range lines {
		l := line.Labels
		step := l["app_screen_name"]
		if u := l["url_full"]; step == "" && u != "" {
			if p, err := url.Parse(u); err == nil {
				step = p.Path
			}
		}
		if step == "" {
			continue
		}
		id := l["session_id"]
		if p := out.Paths[id]; len(p) == 0 || p[len(p)-1] != step {
			out.Paths[id] = append(p, step)
		}
	}
	writeJSON(w, out)
}
