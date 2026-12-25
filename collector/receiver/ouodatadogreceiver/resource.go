package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/url"
	"strconv"
	"strings"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/ptrace"
)

type ddResource struct {
	ID         str      `json:"id"`
	Type       str      `json:"type"`
	Method     str      `json:"method"`
	URL        str      `json:"url"`
	StatusCode *float64 `json:"status_code"`
	Duration   *float64 `json:"duration"`
	Size       *float64 `json:"size"`
	Transfer   *float64 `json:"transfer_size"`
	Decoded    *float64 `json:"decoded_body_size"`
	Encoded    *float64 `json:"encoded_body_size"`
	Protocol   str      `json:"protocol"`
	Blocking   str      `json:"render_blocking_status"`
	Redirect   phase    `json:"redirect"`
	DNS        phase    `json:"dns"`
	Connect    phase    `json:"connect"`
	SSL        phase    `json:"ssl"`
	FirstByte  phase    `json:"first_byte"`
	Download   phase    `json:"download"`
}

type phase struct {
	Start    *float64 `json:"start"`
	Duration *float64 `json:"duration"`
}

// resource translates a request into a CLIENT span, and on mobile the timeline
// record the ouo SDKs send with it. In the browser everything else the page
// loads is a resource too; those are kept only with resource_timing.
func (r *record) resource() (translated bool) {
	var res ddResource
	_ = decode(r.ev.Resource, &res)
	r.id = string(res.ID)
	if r.web() && res.Type != "xhr" && res.Type != "fetch" && res.Type != "beacon" {
		if r.out.project.ResourceTiming {
			r.resourceTiming(res)
		}
		return r.out.project.ResourceTiming
	}
	traceID, spanID := r.requestSpan(res)
	if r.web() {
		return true
	}
	if status := number(res.StatusCode); status >= 500 || status <= 0 {
		r.failedRecord(string(res.Method), string(res.URL), res.StatusCode, "", traceID, spanID)
		return true
	}
	lr := r.emit("http.request", plog.SeverityNumberInfo)
	requestAttributes(lr.Attributes(), string(res.Method), string(res.URL), res.StatusCode)
	lr.SetTraceID(traceID)
	lr.SetSpanID(spanID)
	return true
}

func number(v *float64) float64 {
	if v == nil {
		return 0
	}
	return *v
}

// requestFailed translates the error event the mobile SDKs send instead of a
// resource for a request without an answer: a span and the failure.
func (r *record) requestFailed(method, u string, status *float64, msg string) {
	res := ddResource{ID: str(r.id), Method: str(method), URL: str(u), StatusCode: status}
	traceID, spanID := r.requestSpan(res)
	r.failedRecord(method, u, status, msg, traceID, spanID)
}

func (r *record) failedRecord(method, u string, status *float64, msg string, traceID pcommon.TraceID, spanID pcommon.SpanID) {
	lr := r.emit("http.request.failed", plog.SeverityNumberError)
	a := lr.Attributes()
	requestAttributes(a, method, u, status)
	putStr(a, "error.message", truncate(msg, maxAttrBytes))
	lr.SetTraceID(traceID)
	lr.SetSpanID(spanID)
}

func requestAttributes(a pcommon.Map, method, u string, status *float64) {
	putStr(a, "http.request.method", strings.ToUpper(truncate(method, 32)))
	putStr(a, "url.full", sanitizeURL(u))
	if s := number(status); s > 0 {
		a.PutInt("http.response.status_code", int64(s))
	}
}

// requestSpan adds the request's CLIENT span. With tracing on, the SDK sent its
// ids to the server in the request's headers, so the span joins the backend's
// trace; without, the ids are made from the event's and the span stands alone.
func (r *record) requestSpan(res ddResource) (pcommon.TraceID, pcommon.SpanID) {
	traceID, ok1 := parseTraceID(string(r.ev.DD.TraceID))
	spanID, ok2 := parseSpanID(string(r.ev.DD.SpanID))
	if !ok1 || !ok2 {
		sum := sha256.Sum256([]byte("datadog resource " + r.id))
		traceID, spanID = pcommon.TraceID(sum[:16]), pcommon.SpanID(sum[16:24])
	}
	sp := r.out.span(r.res)
	sp.SetTraceID(traceID)
	sp.SetSpanID(spanID)
	sp.SetKind(ptrace.SpanKindClient)
	method := strings.ToUpper(truncate(string(res.Method), 32))
	sp.SetName(strings.TrimSpace("HTTP " + method))
	setInterval(sp, r.at, number(res.Duration))
	a := sp.Attributes()
	r.put(a, r.sess)
	requestAttributes(a, method, string(res.URL), res.StatusCode)
	if u, err := url.Parse(string(res.URL)); err == nil && u.Host != "" {
		a.PutStr("server.address", u.Hostname())
		a.PutStr("url.scheme", u.Scheme)
		if port, err := strconv.Atoi(u.Port()); err == nil {
			a.PutInt("server.port", int64(port))
		}
	}
	putNum(a, "http.response.body.size", res.Size)
	putStr(a, "ouo.datadog.resource.type", truncate(string(res.Type), maxNameBytes))
	putStr(a, "ouo.datadog.event_id", truncate(r.id, maxNameBytes))
	if s := number(res.StatusCode); s >= 500 || s <= 0 {
		sp.Status().SetCode(ptrace.StatusCodeError)
	}
	return traceID, spanID
}

func setInterval(sp ptrace.Span, start time.Time, ns float64) {
	if !(ns > 0) || ns > float64(24*time.Hour) {
		ns = 0
	}
	sp.SetStartTimestamp(pcommon.NewTimestampFromTime(start))
	sp.SetEndTimestamp(pcommon.NewTimestampFromTime(start.Add(time.Duration(ns))))
}

// parseTraceID reads 32 hex characters, or the 64-bit decimal number of the
// browser SDK, which sends it padded with zeros in traceparent.
func parseTraceID(s string) (id pcommon.TraceID, ok bool) {
	if len(s) == 32 {
		b, err := hex.DecodeString(s)
		return pcommon.TraceID(append(b, id[len(b):]...)), err == nil && [16]byte(b) != [16]byte{}
	}
	n, err := strconv.ParseUint(s, 10, 64)
	binary.BigEndian.PutUint64(id[8:], n)
	return id, err == nil && n != 0
}

// parseSpanID reads a 64-bit decimal number.
func parseSpanID(s string) (id pcommon.SpanID, ok bool) {
	n, err := strconv.ParseUint(s, 10, 64)
	binary.BigEndian.PutUint64(id[:], n)
	return id, err == nil && n != 0
}

func (r *record) resourceTiming(res ddResource) {
	a := r.emit("browser.resource_timing", plog.SeverityNumberInfo).Attributes()
	requestAttributes(a, "", string(res.URL), res.StatusCode)
	const prefix = "ouo.datadog.resource."
	putStr(a, prefix+"type", truncate(string(res.Type), maxNameBytes))
	putStr(a, prefix+"render_blocking_status", truncate(string(res.Blocking), maxNameBytes))
	putStr(a, prefix+"protocol", truncate(string(res.Protocol), maxNameBytes))
	putMs(a, prefix+"duration_ms", res.Duration)
	putNum(a, prefix+"transfer_size", res.Transfer)
	putNum(a, prefix+"encoded_body_size", res.Encoded)
	putNum(a, prefix+"decoded_body_size", res.Decoded)
	for k, p := range map[string]phase{"redirect": res.Redirect, "dns": res.DNS, "connect": res.Connect, "ssl": res.SSL, "first_byte": res.FirstByte, "download": res.Download} {
		putMs(a, prefix+k+"_ms", p.Duration)
	}
}

// ddSpan is a span of the mobile SDKs' own tracing feature. meta and metrics
// hold everything else: nested on Android, with dotted names beside the other
// fields on iOS.
type ddSpan struct {
	TraceID  str             `json:"trace_id"`
	SpanID   str             `json:"span_id"`
	ParentID str             `json:"parent_id"`
	Name     str             `json:"name"`
	Service  str             `json:"service"`
	Resource str             `json:"resource"`
	Start    *float64        `json:"start"`
	Duration *float64        `json:"duration"`
	Error    *float64        `json:"error"`
	Meta     json.RawMessage `json:"meta"`
	meta     map[string]string
}

func (t *translator) spans(j job, body []byte, out *output) error {
	if t.sessions.duplicate(j.project, "spans", body) {
		return errDuplicate
	}
	lines, err := t.lines(j.project, body)
	if err != nil {
		return err
	}
	left := maxEvents // of spans, over all lines
	for _, line := range lines {
		var envelope struct {
			Spans json.RawMessage `json:"spans"`
			Env   str             `json:"env"`
		}
		if decode(line, &envelope) != nil {
			t.drop(j.project, "malformed")
			continue
		}
		spans := items(envelope.Spans, left+1)
		if len(spans) > left {
			t.drop(j.project, "too_many_events")
			spans = spans[:left]
		}
		left -= len(spans)
		for _, raw := range spans {
			t.count(j.project, "span", t.span(j, raw, string(envelope.Env), out))
		}
		if left == 0 {
			break
		}
	}
	return nil
}

func (t *translator) span(j job, raw []byte, env string, out *output) bool {
	var s ddSpan
	if decode(raw, &s) != nil {
		return false
	}
	s.readMeta(raw)
	low, ok1 := parseHex(string(s.TraceID))
	id, ok2 := parseHex(string(s.SpanID))
	if !ok1 || !ok2 || low == 0 || id == 0 || s.Start == nil {
		return false
	}
	high, _ := parseHex(s.meta["_dd.p.tid"])
	var traceID pcommon.TraceID
	var spanID, parentID pcommon.SpanID
	binary.BigEndian.PutUint64(traceID[:8], high)
	binary.BigEndian.PutUint64(traceID[8:], low)
	binary.BigEndian.PutUint64(spanID[:], id)
	if parent, ok := parseHex(string(s.ParentID)); ok {
		binary.BigEndian.PutUint64(parentID[:], parent)
	}

	short := func(v string) string { return truncate(v, maxNameBytes) }
	res := newResource(firstString(s.meta["_dd.source"], j.source), "")
	res.service = firstString(j.project.ServiceName, short(string(s.Service)), "unknown_service")
	res.version, res.build, res.env = short(s.meta["version"]), short(s.meta["build_version"]), short(env)
	res.sdkVersion = firstString(short(s.meta["tracer.version"]), j.sdkVersion)
	who := about{res: res, viewID: hexID(s.meta["_dd.view.id"]), screen: short(s.meta["view.name"]), user: short(s.meta["usr.id"])}
	sess := t.sessions.get(j.project, s.meta["_dd.session.id"], j.receivedAt)

	sp := out.span(res)
	sp.SetTraceID(traceID)
	sp.SetSpanID(spanID)
	sp.SetParentSpanID(parentID)
	sp.SetName(firstString(sanitizeText(truncate(string(s.Name), maxNameBytes*2)), "span"))
	sp.SetKind(ptrace.SpanKindInternal)
	if s.meta["span.kind"] == "client" && s.meta["http.url"] != "" {
		sp.SetKind(ptrace.SpanKindClient)
	}
	start := out.observed
	if ns := *s.Start; ns > 0 && ns < math.MaxInt64 {
		if at := time.Unix(0, int64(ns)); at.Sub(out.observed) <= maxFuture {
			start = at
		}
	}
	setInterval(sp, start, number(s.Duration))
	if number(s.Error) != 0 {
		sp.Status().SetCode(ptrace.StatusCodeError)
	}
	a := sp.Attributes()
	who.put(a, sess)
	putStr(a, "ouo.datadog.resource.name", truncate(string(s.Resource), maxAttrBytes))
	if u := s.meta["http.url"]; u != "" {
		status, err := strconv.ParseFloat(s.meta["http.status_code"], 64)
		if err != nil {
			status = 0
		}
		requestAttributes(a, s.meta["http.method"], u, &status)
	}
	if j.project.copyContext() {
		n := 0
		for _, k := range sortedKeys(s.meta) {
			if n < maxAttrs && !knownMeta(k) {
				a.PutStr(contextPrefix+k, s.meta[k])
				n++
			}
		}
	}
	return true
}

// readMeta collects the scalar meta fields of a span by their dotted names.
func (s *ddSpan) readMeta(raw []byte) {
	s.meta = map[string]string{}
	var walk func(prefix string, raw []byte, depth int)
	walk = func(prefix string, raw []byte, depth int) {
		members(raw, func(k string, v json.RawMessage) bool {
			var text str
			switch {
			case v[0] == '{' && depth < 4:
				walk(prefix+k+".", v, depth+1)
			case json.Unmarshal(v, &text) == nil && text != "" && len(prefix+k) <= maxNameBytes:
				s.meta[prefix+k] = truncate(string(text), maxAttrBytes)
			}
			return len(s.meta) < 4*maxAttrs
		})
	}
	walk("", s.Meta, 0)
	members(raw, func(k string, v json.RawMessage) bool {
		var text str
		if name, ok := strings.CutPrefix(k, "meta."); ok && json.Unmarshal(v, &text) == nil && text != "" {
			s.meta[truncate(name, maxNameBytes)] = truncate(string(text), maxAttrBytes)
		}
		return len(s.meta) < 4*maxAttrs
	})
}

// knownMeta reports the meta fields of the SDK; the rest are the app's tags.
// Those about the user are left out on purpose: names and e-mail addresses.
func knownMeta(k string) bool {
	switch first, _, _ := strings.Cut(k, "."); first {
	case "view", "usr", "account", "network", "device", "os", "http", "tracer", "span", "version", "build_version", "env", "variant", "service",
		"application_id", "session_id", "session_sample_rate", "user_action", "language", "process_id", "runtime-id", "thread": // Android
		return true
	}
	return strings.HasPrefix(k, "_")
}
