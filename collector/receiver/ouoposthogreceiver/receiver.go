package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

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

	"github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver/internal/metadata"
)

// hopHeaders are connection-scoped (RFC 9110 section 7.6.1) and never forwarded.
var hopHeaders = map[string]bool{
	"Connection": true, "Keep-Alive": true, "Proxy-Connection": true, "Te": true,
	"Trailer": true, "Transfer-Encoding": true, "Upgrade": true,
	"Proxy-Authenticate": true, "Proxy-Authorization": true,
}

// maxAnswerBytes bounds the copy of an upstream answer the translator reads.
const maxAnswerBytes = 1 << 20

// job is one accepted capture request waiting for translation.
type job struct {
	project    *project
	class      class
	token      string
	body       []byte // as sent
	query      url.Values
	encoding   string
	sentAt     time.Time // zero: not known from the headers or the query
	receivedAt time.Time
	answer     upstreamAnswer
	info       client.Info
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

type posthogReceiver struct {
	cfg      *Config
	set      receiver.Settings
	next     consumer.Logs
	projects map[string]*project // by token
	// passthrough takes what the table does not match (nil: 401/404); tokenless
	// takes assets and preflights, which carry no token, and unreadable bodies:
	// the passthrough, else the first row, whose upstream is then every row's.
	passthrough, tokenless *project
	client                 *http.Client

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

	server  *http.Server
	serveWG sync.WaitGroup
	addr    net.Addr
}

func newReceiver(set receiver.Settings, cfg *Config, next consumer.Logs) (*posthogReceiver, error) {
	r := &posthogReceiver{
		cfg: cfg, set: set, next: next,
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
		p, err := newProject(ProjectConfig{Upstream: cfg.PassthroughUpstream, AssetsUpstream: cfg.PassthroughAssetsUpstream})
		if err != nil {
			return nil, err
		}
		r.passthrough, r.tokenless = p, p
	}
	for _, pc := range cfg.Projects {
		p, err := newProject(pc)
		if err != nil {
			return nil, err
		}
		if r.tokenless == nil {
			r.tokenless = p
		}
		for _, t := range pc.Tokens {
			r.projects[t] = p
		}
	}
	r.translator = newTranslator(cfg, r.countEvent, r.drop)

	meter := set.MeterProvider.Meter(metadata.ScopeName)
	var errs [5]error
	r.requests, errs[0] = meter.Int64Counter("ouo_posthog_requests_total",
		metric.WithDescription("Requests by ouo project, path class and outcome (forwarded, passthrough, accepted_local, rejected, upstream_error)."),
		metric.WithUnit("{request}"))
	r.upstreamDur, errs[1] = meter.Float64Histogram("ouo_posthog_upstream_duration_seconds",
		metric.WithDescription("Time from receiving the request to the upstream PostHog response headers."),
		metric.WithUnit("s"))
	r.events, errs[2] = meter.Int64Counter("ouo_posthog_events_total",
		metric.WithDescription("PostHog events seen by the translator, by name and whether they were translated."),
		metric.WithUnit("{event}"))
	r.dropped, errs[3] = meter.Int64Counter("ouo_posthog_translate_dropped_total",
		metric.WithDescription("Requests, events or chunks the translator dropped, by reason."),
		metric.WithUnit("{drop}"))
	_, errs[4] = meter.Int64ObservableGauge("ouo_posthog_queue_bytes",
		metric.WithDescription("Request bytes waiting for translation."),
		metric.WithUnit("By"),
		metric.WithInt64Callback(func(_ context.Context, o metric.Int64Observer) error {
			o.Observe(r.queuedBytes.Load())
			return nil
		}))
	return r, errors.Join(errs[:]...)
}

// Start implements component.Component.
func (r *posthogReceiver) Start(ctx context.Context, host component.Host) error {
	sc := r.cfg.ServerConfig
	// A non-nil empty list disables confighttp's decompressor, so the handler
	// sees the body exactly as the SDK sent it.
	sc.CompressionAlgorithms = []string{}
	// The handler is not wrapped in a ServeMux: a mux redirects paths it would
	// clean (`//e/`) instead of letting them through.
	srv, err := sc.ToServer(ctx, host.GetExtensions(), r.set.TelemetrySettings, http.HandlerFunc(r.handle))
	if err != nil {
		return err
	}
	ln, err := sc.ToListener(ctx)
	if err != nil {
		return err
	}
	r.server, r.addr = srv, ln.Addr()
	r.set.Logger.Info("Starting PostHog bridge HTTP server", zap.Stringer("endpoint", r.addr), zap.Int("projects", len(r.cfg.Projects)))
	// One worker: a session's records and a replay stream's sequence numbers
	// follow the order in which PostHog accepted the requests.
	r.worker.Go(r.work)
	r.serveWG.Go(func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			componentstatus.ReportStatus(host, componentstatus.NewFatalErrorEvent(err))
		}
	})
	return nil
}

// Shutdown implements component.Component. Waiting translations are drained
// until ctx expires.
func (r *posthogReceiver) Shutdown(ctx context.Context) error {
	if r.server == nil {
		return nil
	}
	err := r.server.Shutdown(ctx)
	r.serveWG.Wait()
	r.closing.Lock()
	if !r.closed {
		r.closed = true
		close(r.queue)
	}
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

func (r *posthogReceiver) handle(w http.ResponseWriter, req *http.Request) {
	received := time.Now()
	c := classify(req.URL.Path)
	body, err := io.ReadAll(req.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			r.count("", c, "rejected", http.StatusRequestEntityTooLarge)
			writeError(w, http.StatusRequestEntityTooLarge, "validation_error", "request_too_large")
			return
		}
		// The client went away mid-upload; nothing to answer.
		r.count("", c, "rejected", 0)
		return
	}
	token, readable := requestToken(req, body, r.cfg.MaxTranslateBytes)
	p := r.projects[token]
	translate := p != nil && c.capture() && req.Method == http.MethodPost
	if p == nil {
		p = r.passthrough
	}
	if p == nil && (!readable || token == "" && (c == classAssets || req.Method == http.MethodOptions)) {
		// PostHog reads the token of a body the bridge cannot read.
		p = r.tokenless
	}
	if p == nil {
		// Never forward for an unknown token: the bridge is not an open proxy.
		status := http.StatusNotFound
		if c.capture() {
			status = http.StatusUnauthorized
		}
		r.count("", c, "rejected", status)
		writeError(w, status, "authentication_error", "invalid_api_key")
		return
	}

	if !readable && !translate && c.capture() {
		r.drop(p, "encoding")
	}
	upstream := p.upstream
	if c == classAssets && (p.upstream != nil || strings.HasPrefix(req.URL.Path, "/static/")) {
		upstream = p.assets
	}
	if upstream == nil {
		r.count(p.OuoProjectID, c, "accepted_local", answerLocally(w, req, p, c, token))
		if translate {
			_ = http.NewResponseController(w).Flush()
			r.enqueue(r.newJob(p, c, token, req, body, received, upstreamAnswer{}))
		}
		return
	}

	status, answer, err := r.proxy(w, req, upstream, body, translate, func() {
		r.upstreamDur.Record(context.Background(), time.Since(received).Seconds(), metric.WithAttributes(attribute.String("class", string(c))))
	})
	outcome := "forwarded"
	switch {
	case status == 0:
		outcome = "upstream_error"
		r.set.Logger.Warn("PostHog upstream unreachable; aborting the client connection so the SDK retries",
			zap.String("upstream", upstream.Host), zap.Error(err))
	case p == r.passthrough:
		outcome = "passthrough"
	}
	r.count(p.OuoProjectID, c, outcome, status)
	if translate && status >= 200 && status < 300 {
		r.enqueue(r.newJob(p, c, token, req, body, received, parseAnswer(answer)))
	}
	if err != nil {
		// The SDK sees what it would see without the bridge: a broken connection,
		// not a 5xx and not a shortened answer. It keeps the events and retries.
		panic(http.ErrAbortHandler)
	}
}

// forwardHeader is the request's header for the upstream: every end-to-end
// header as sent, with the client address appended to X-Forwarded-For
// (PostHog takes the user's IP and GeoIP from it). Cookies stay here: on a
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

// proxy sends the request to base unchanged (method, path, query, body, end-to-end
// headers but cookies) and streams the answer back unchanged. status is 0 when nothing was
// written to w. An error means the SDK must not see a complete answer. With
// keep, the start of the answer's body is returned as well.
func (r *posthogReceiver) proxy(w http.ResponseWriter, req *http.Request, base *url.URL, body []byte, keep bool, onHeaders func()) (status int, answer []byte, err error) {
	// Once the bridge has the whole request, a client that hangs up (a beacon
	// on page unload) must not cancel it: PostHog would have received it.
	ctx, cancel := context.WithCancel(context.WithoutCancel(req.Context()))
	defer cancel()
	// The timeout covers the time to the headers only; bodies stream.
	headerTimer := time.AfterFunc(r.cfg.UpstreamTimeout, cancel)
	defer headerTimer.Stop()

	target := *base
	target.Path = base.Path + req.URL.Path
	target.RawPath = base.EscapedPath() + req.URL.EscapedPath()
	target.RawQuery, target.ForceQuery = req.URL.RawQuery, req.URL.ForceQuery
	out := (&http.Request{
		Method: req.Method, URL: &target, Host: target.Host, Header: forwardHeader(req),
		ContentLength: int64(len(body)), Body: http.NoBody,
	}).WithContext(ctx)
	if len(body) > 0 {
		out.Body = io.NopCloser(bytes.NewReader(body))
		out.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	}
	resp, err := r.client.Do(out)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	headerTimer.Stop()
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
	clientGone := false
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if keep && len(answer) < maxAnswerBytes {
				answer = append(answer, buf[:n]...)
			}
			if !clientGone {
				_, writeErr := w.Write(buf[:n])
				_ = rc.Flush()
				clientGone = writeErr != nil
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return resp.StatusCode, answer, readErr
		}
		if clientGone && !keep {
			break
		}
	}
	// The SDK has its answer before the translation is queued.
	_ = rc.Flush()
	return resp.StatusCode, answer, nil
}

func (r *posthogReceiver) newJob(p *project, c class, token string, req *http.Request, body []byte, received time.Time, a upstreamAnswer) job {
	j := job{
		project: p, class: c, token: token, body: body, query: req.URL.Query(),
		encoding: req.Header.Get("Content-Encoding"), sentAt: sentAt(req), receivedAt: received, answer: a,
		info: client.Info{Auth: projectAuth(p.OuoProjectID)},
	}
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
func (r *posthogReceiver) enqueue(j job) {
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

func (r *posthogReceiver) work() {
	for j := range r.queue {
		r.process(j)
		r.queuedBytes.Add(-int64(len(j.body)))
	}
}

// process translates one request; a translator panic drops that request
// instead of taking the collector, and with it the forwarding, down.
func (r *posthogReceiver) process(j job) {
	defer func() {
		if v := recover(); v != nil {
			r.drop(j.project, "panic")
			r.set.Logger.Error("translator panicked; request dropped (it was forwarded)", zap.Any("panic", v), zap.Stack("stack"))
		}
	}()
	ctx := client.NewContext(context.Background(), j.info)
	for _, ld := range r.translator.translate(j) {
		if err := r.next.ConsumeLogs(ctx, ld); err != nil {
			r.drop(j.project, "consumer")
			r.set.Logger.Debug("records rejected by the pipeline", zap.Error(err))
		}
	}
}

func (r *posthogReceiver) count(projectID string, c class, outcome string, status int) {
	r.requests.Add(context.Background(), 1, metric.WithAttributes(
		attribute.String("ouo.project.id", projectID), attribute.String("class", string(c)),
		attribute.String("outcome", outcome), attribute.Int("status_code", status)))
}

func (r *posthogReceiver) countEvent(p *project, name string, translated bool) {
	r.events.Add(context.Background(), 1, metric.WithAttributes(
		attribute.String("ouo.project.id", p.OuoProjectID), attribute.String("event", name), attribute.Bool("translated", translated)))
}

func (r *posthogReceiver) drop(p *project, reason string) {
	r.dropped.Add(context.Background(), 1, metric.WithAttributes(
		attribute.String("ouo.project.id", p.OuoProjectID), attribute.String("reason", reason)))
}

func clientIP(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return remoteAddr
	}
	return host
}

// writeError answers in PostHog's error shape.
func writeError(w http.ResponseWriter, status int, typ, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, `{"type":"`+typ+`","code":"`+code+`"}`)
}
