package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/collector/client"
	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/component/componentstatus"
	"go.opentelemetry.io/collector/consumer"
	"go.opentelemetry.io/collector/receiver"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.uber.org/zap"

	"github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver/internal/metadata"
)

// hopHeaders are connection-scoped (RFC 9110 section 7.6.1) and never forwarded.
var hopHeaders = map[string]bool{
	"Connection": true, "Keep-Alive": true, "Proxy-Connection": true, "Te": true,
	"Trailer": true, "Transfer-Encoding": true, "Upgrade": true,
	"Proxy-Authenticate": true, "Proxy-Authorization": true,
}

// job is one accepted request waiting for translation.
type job struct {
	project     *project
	target      target
	contentType string
	source      string // the SDK, by the request: "browser", "ios", ...
	sdkVersion  string
	body        []byte // as sent
	receivedAt  time.Time
	info        client.Info
}

// projectAuth exposes the bridged project id as client.Info.Auth the way the
// basicauth extension does (`username`), so resource/project and ouoratelimit
// treat bridged telemetry like Basic-authenticated OTLP.
type projectAuth string

func (p projectAuth) GetAttribute(name string) any {
	if name == "username" {
		return string(p)
	}
	return nil
}

func (projectAuth) GetAttributeNames() []string { return []string{"username"} }

type datadogReceiver struct {
	cfg         *Config
	set         receiver.Settings
	logs        consumer.Logs   // nil: not in a logs pipeline
	traces      consumer.Traces // nil: not in a traces pipeline
	release     func()
	projects    map[string]*project // by client token
	passthrough *project            // takes unknown tokens; nil: refused
	client      *http.Client

	queue       chan job
	queuedBytes atomic.Int64
	closing     sync.RWMutex // guards queue against a send after Shutdown closed it
	closed      bool
	worker      sync.WaitGroup
	translator  *translator

	requests    metric.Int64Counter
	upstreamDur metric.Float64Histogram
	events      metric.Int64Counter
	dropped     metric.Int64Counter

	start, stop sync.Once
	stopErr     error
	server      *http.Server
	serveWG     sync.WaitGroup
	addr        net.Addr
}

func newReceiver(set receiver.Settings, cfg *Config) (*datadogReceiver, error) {
	r := &datadogReceiver{
		cfg: cfg, set: set, release: func() {},
		projects: map[string]*project{},
		queue:    make(chan job, cfg.TranslateQueueSize),
		client: &http.Client{
			Transport: &http.Transport{
				Proxy:               http.ProxyFromEnvironment,
				DialContext:         (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
				ForceAttemptHTTP2:   true,
				MaxIdleConns:        256,
				MaxIdleConnsPerHost: 64,
				IdleConnTimeout:     90 * time.Second,
				TLSHandshakeTimeout: 10 * time.Second,
				// Never add Accept-Encoding nor gunzip the answer: the SDK must get
				// the upstream's bytes and headers.
				DisableCompression: true,
			},
			// Return redirects to the SDK instead of following them.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if cfg.PassthroughUpstream != "" {
		p, err := newProject(ProjectConfig{Upstream: cfg.PassthroughUpstream})
		if err != nil {
			return nil, err
		}
		r.passthrough = p
	}
	for _, pc := range cfg.Projects {
		p, err := newProject(pc)
		if err != nil {
			return nil, err
		}
		for _, t := range pc.ClientTokens {
			r.projects[t] = p
		}
	}
	r.translator = newTranslator(cfg, r.countEvent, r.drop)

	meter := set.MeterProvider.Meter(metadata.ScopeName)
	var errs [5]error
	r.requests, errs[0] = meter.Int64Counter("ouo_datadog_requests_total",
		metric.WithDescription("Requests by ouo project, intake track and outcome (forwarded, passthrough, accepted_local, rejected, upstream_error)."),
		metric.WithUnit("{request}"))
	r.upstreamDur, errs[1] = meter.Float64Histogram("ouo_datadog_upstream_duration_seconds",
		metric.WithDescription("Time from receiving the request to the Datadog response headers."),
		metric.WithUnit("s"))
	r.events, errs[2] = meter.Int64Counter("ouo_datadog_events_total",
		metric.WithDescription("Datadog events seen by the translator, by type and whether they were translated."),
		metric.WithUnit("{event}"))
	r.dropped, errs[3] = meter.Int64Counter("ouo_datadog_translate_dropped_total",
		metric.WithDescription("Requests, events or chunks the translator dropped, by reason."),
		metric.WithUnit("{drop}"))
	_, errs[4] = meter.Int64ObservableGauge("ouo_datadog_queue_bytes",
		metric.WithDescription("Request bytes waiting for translation."),
		metric.WithUnit("By"),
		metric.WithInt64Callback(func(_ context.Context, o metric.Int64Observer) error {
			o.Observe(r.queuedBytes.Load())
			return nil
		}))
	return r, errors.Join(errs[:]...)
}

// Start implements component.Component. The logs and the traces pipeline both
// start the one receiver.
func (r *datadogReceiver) Start(ctx context.Context, host component.Host) (err error) {
	r.start.Do(func() { err = r.listen(ctx, host) })
	return err
}

func (r *datadogReceiver) listen(ctx context.Context, host component.Host) error {
	sc := r.cfg.ServerConfig
	// A non-nil empty list disables confighttp's decompressor, so the handler
	// sees the body exactly as the SDK sent it.
	sc.CompressionAlgorithms = []string{}
	srv, err := sc.ToServer(ctx, host.GetExtensions(), r.set.TelemetrySettings, http.HandlerFunc(r.handle))
	if err != nil {
		return err
	}
	ln, err := sc.ToListener(ctx)
	if err != nil {
		return err
	}
	r.server, r.addr = srv, ln.Addr()
	r.set.Logger.Info("Starting Datadog bridge HTTP server", zap.Stringer("endpoint", r.addr), zap.Int("projects", len(r.cfg.Projects)))
	// One worker: a session's records and a replay stream's sequence numbers
	// follow the order in which Datadog accepted the requests.
	r.worker.Go(r.work)
	r.serveWG.Go(func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			componentstatus.ReportStatus(host, componentstatus.NewFatalErrorEvent(err))
		}
	})
	return nil
}

// Shutdown implements component.Component. Waiting translations and the views
// whose last state was not reported yet are drained until ctx expires.
func (r *datadogReceiver) Shutdown(ctx context.Context) error {
	r.stop.Do(func() { r.stopErr = r.shutdown(ctx) })
	return r.stopErr
}

func (r *datadogReceiver) shutdown(ctx context.Context) error {
	defer r.release()
	if r.server == nil {
		return nil
	}
	err := r.server.Shutdown(ctx)
	r.serveWG.Wait()
	r.closing.Lock()
	r.closed = true
	close(r.queue)
	r.closing.Unlock()
	done := make(chan struct{})
	go func() { r.worker.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
	r.client.CloseIdleConnections()
	return err
}

func (r *datadogReceiver) handle(w http.ResponseWriter, req *http.Request) {
	received := time.Now()
	t, targetErr := parseTarget(req)
	p := r.projects[t.token]
	translate := p != nil && req.Method == http.MethodPost && translated(t.track)
	if p == nil {
		p = r.passthrough
	}
	// Nothing in the body decides where it goes, so a refused request is not read.
	if targetErr != nil {
		r.count(nil, t, "rejected", http.StatusNotFound)
		answer(w, http.StatusNotFound, `{"errors":["not a Datadog intake path"]}`)
		return
	}
	if p == nil {
		r.count(nil, t, "rejected", http.StatusForbidden)
		answer(w, http.StatusForbidden, `{"errors":["unknown client token"]}`)
		return
	}
	body, err := io.ReadAll(req.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			r.count(p, t, "rejected", http.StatusRequestEntityTooLarge)
			answer(w, http.StatusRequestEntityTooLarge, `{"errors":["request too large"]}`)
			return
		}
		// The client went away mid-upload; nothing to answer.
		r.count(p, t, "rejected", 0)
		return
	}

	if p.upstream == nil {
		status := http.StatusAccepted
		if req.Method == http.MethodOptions {
			status = http.StatusNoContent
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", req.Header.Get("Access-Control-Request-Headers"))
		}
		answer(w, status, "{}")
		_ = http.NewResponseController(w).Flush()
		r.count(p, t, "accepted_local", status)
		if translate {
			r.enqueue(newJob(p, t, req, body, received))
		}
		return
	}

	status, err := r.proxy(w, req, p.upstream, t, body, func() {
		r.upstreamDur.Record(context.Background(), time.Since(received).Seconds(), metric.WithAttributes(attribute.String("track", t.track)))
	})
	outcome := "forwarded"
	switch {
	case status == 0:
		// A dropped connection would be the honest mirror, but browser-rum gives
		// events up then (it takes them for delivered) and every SDK sends again
		// what was answered with a 503 (spec section 3.3).
		outcome, status = "upstream_error", http.StatusServiceUnavailable
		r.set.Logger.Warn("Datadog intake unreachable; answering 503 so the SDK retries", zap.String("upstream", p.upstream.Host), zap.Error(withoutURL(err)))
		answer(w, status, `{"errors":["upstream unreachable"]}`)
		err = nil
	case p == r.passthrough:
		outcome = "passthrough"
	}
	r.count(p, t, outcome, status)
	if translate && status >= 200 && status < 300 {
		r.enqueue(newJob(p, t, req, body, received))
	}
	if err != nil {
		panic(http.ErrAbortHandler) // the answer broke off; the SDK sees that too
	}
}

// translated reports whether the bridge reads a track. The others are forwarded only.
func translated(track string) bool {
	return track == "rum" || track == "logs" || track == "replay" || track == "spans"
}

// forwardHeader is the request's header for the upstream: every end-to-end
// header as sent, with the client address appended to X-Forwarded-For
// (Datadog takes the user's IP and location from it). Cookies stay here: on a
// bridge under the app's own domain they are the app's, and no SDK needs them.
func forwardHeader(req *http.Request) http.Header {
	h := endToEnd(req.Header)
	h.Del("Cookie")
	if ip := clientIP(req.RemoteAddr); ip != "" {
		h.Set("X-Forwarded-For", strings.Join(append(req.Header.Values("X-Forwarded-For"), ip), ", "))
	}
	if h["User-Agent"] == nil {
		h["User-Agent"] = []string{""} // keeps net/http from sending its own
	}
	return h
}

// endToEnd copies a header without its hop-by-hop fields.
func endToEnd(in http.Header) http.Header {
	out := make(http.Header, len(in)+2)
	for k, vs := range in {
		if !hopHeaders[k] {
			out[k] = append([]string(nil), vs...)
		}
	}
	for _, v := range in.Values("Connection") {
		for name := range strings.SplitSeq(v, ",") {
			out.Del(strings.TrimSpace(name))
		}
	}
	return out
}

// proxy asks base for the target with the request's method, body and end-to-end
// headers (but cookies) and streams the answer back unchanged. status is 0 when
// nothing was written to w. An error with a status means the answer broke off.
func (r *datadogReceiver) proxy(w http.ResponseWriter, req *http.Request, base *url.URL, t target, body []byte, onHeaders func()) (status int, err error) {
	// Once the bridge has the whole request, a client that hangs up (a beacon
	// on page unload) must not cancel it: Datadog would have received it.
	ctx, cancel := context.WithCancel(context.WithoutCancel(req.Context()))
	defer cancel()
	// The timeout covers the time to the headers, then every pause of the body.
	timer := time.AfterFunc(r.cfg.UpstreamTimeout, cancel)
	defer timer.Stop()

	to := *base
	to.Path, to.RawPath, to.RawQuery = base.Path+t.path, "", t.rawQuery
	out := (&http.Request{
		Method: req.Method, URL: &to, Host: to.Host, Header: forwardHeader(req),
		ContentLength: int64(len(body)), Body: http.NoBody,
	}).WithContext(ctx)
	if len(body) > 0 {
		out.Body = io.NopCloser(bytes.NewReader(body))
		out.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	}
	resp, err := r.client.Do(out)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	onHeaders()

	h := w.Header()
	for k, vs := range endToEnd(resp.Header) {
		h[k] = vs
	}
	// net/http fills these in when absent; a nil entry keeps them absent.
	for _, k := range []string{"Content-Type", "Date"} {
		if _, ok := h[k]; !ok {
			h[k] = nil
		}
	}
	w.WriteHeader(resp.StatusCode)
	rc := http.NewResponseController(w)
	buf := make([]byte, 32<<10)
	defer func() { _ = rc.SetWriteDeadline(time.Time{}) }()
	for {
		timer.Reset(r.cfg.UpstreamTimeout)
		n, readErr := resp.Body.Read(buf)
		timer.Stop()
		if n > 0 {
			_ = rc.SetWriteDeadline(time.Now().Add(r.cfg.UpstreamTimeout)) // or a client that stops reading
			if _, writeErr := w.Write(buf[:n]); writeErr != nil {
				return resp.StatusCode, nil // the client has gone; Datadog has the request
			}
			_ = rc.Flush()
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return resp.StatusCode, readErr
		}
	}
	// The SDK has its answer before the translation is queued.
	_ = rc.Flush()
	return resp.StatusCode, nil
}

func newJob(p *project, t target, req *http.Request, body []byte, received time.Time) job {
	j := job{
		project: p, target: t, contentType: req.Header.Get("Content-Type"), body: body, receivedAt: received,
		info: client.Info{Auth: projectAuth(p.OuoProjectID)},
	}
	// The browser SDK says it in the query, the others in headers, or both.
	source, _ := rawParam(t.rawQuery, "ddsource")
	j.source = firstString(source, req.Header.Get("DD-EVP-ORIGIN"))
	version, _ := rawParam(t.rawQuery, "dd-evp-origin-version")
	version, _ = url.QueryUnescape(version)
	j.sdkVersion = truncate(firstString(version, req.Header.Get("DD-EVP-ORIGIN-VERSION")), maxNameBytes)
	if ip := net.ParseIP(clientIP(req.RemoteAddr)); ip != nil {
		j.info.Addr = &net.IPAddr{IP: ip}
	}
	if xff := req.Header.Values("X-Forwarded-For"); len(xff) > 0 {
		// For ouoratelimit's `key_from: x_forwarded_for`.
		j.info.Metadata = client.NewMetadata(map[string][]string{"X-Forwarded-For": xff})
	}
	return j
}

// enqueue hands a request to the translator without ever blocking.
func (r *datadogReceiver) enqueue(j job) {
	n := int64(len(j.body))
	r.closing.RLock()
	defer r.closing.RUnlock()
	if r.closed {
		r.drop(j.project, "shutdown")
		return
	}
	if r.queuedBytes.Add(n) > r.cfg.TranslateQueueBytes {
		r.queuedBytes.Add(-n)
		r.drop(j.project, "queue_bytes")
		return
	}
	select {
	case r.queue <- j:
	default:
		r.queuedBytes.Add(-n)
		r.drop(j.project, "queue_full")
	}
}

func (r *datadogReceiver) work() {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		select {
		case j, ok := <-r.queue:
			if !ok {
				for more := true; more; {
					more = false // also when it panics
					r.guard(nil, func() []batch {
						batches := r.translator.finishAll()
						more = len(batches) > 0
						return batches
					})
				}
				return
			}
			r.guard(j.project, func() []batch { return r.translator.translate(j) })
			r.queuedBytes.Add(-int64(len(j.body)))
		case now := <-tick.C:
			r.guard(nil, func() []batch { return r.translator.sweep(now) })
		}
	}
}

// guard runs one step of the translator and sends what it returns. A panic
// drops that step instead of taking the collector, and with it the forwarding, down.
func (r *datadogReceiver) guard(p *project, step func() []batch) {
	defer func() {
		if v := recover(); v != nil {
			r.drop(p, "panic")
			r.set.Logger.Error("translator panicked; request dropped (it was forwarded)", zap.Any("panic", v), zap.Stack("stack"))
		}
	}()
	for _, b := range step() {
		ctx := client.NewContext(context.Background(), b.info)
		var err error
		switch {
		case !b.isSpans:
			if r.logs != nil {
				err = r.logs.ConsumeLogs(ctx, b.logs)
			}
		case r.traces != nil:
			err = r.traces.ConsumeTraces(ctx, b.traces)
		}
		if err != nil {
			r.drop(b.project, "consumer")
			r.set.Logger.Debug("records rejected by the pipeline", zap.Error(err))
		}
	}
}

func (r *datadogReceiver) count(p *project, t target, outcome string, status int) {
	r.requests.Add(context.Background(), 1, metric.WithAttributes(
		attribute.String("ouo.project.id", p.id()), attribute.String("track", t.track),
		attribute.String("outcome", outcome), attribute.Int("status_code", status)))
}

func (r *datadogReceiver) countEvent(p *project, typ string, translated bool) {
	r.events.Add(context.Background(), 1, metric.WithAttributes(
		attribute.String("ouo.project.id", p.id()), attribute.String("event", typ), attribute.Bool("translated", translated)))
}

func (r *datadogReceiver) drop(p *project, reason string) {
	r.dropped.Add(context.Background(), 1, metric.WithAttributes(
		attribute.String("ouo.project.id", p.id()), attribute.String("reason", reason)))
}

func clientIP(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return remoteAddr
	}
	return host
}

// withoutURL leaves the request's URL, and the client token in it, out of the log.
func withoutURL(err error) error {
	var u *url.Error
	if errors.As(err, &u) {
		return u.Err
	}
	return err
}

// answer writes the bridge's own answer. Any origin may read it, as Datadog's:
// a browser hides the status of an answer without the header, and the SDK then
// does not know that it should retry.
func answer(w http.ResponseWriter, status int, body string) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	if status == http.StatusNoContent {
		w.WriteHeader(status)
		return
	}
	h.Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}
