package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"go.opentelemetry.io/collector/client"
	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/ptrace"
)

const (
	platformWeb    = "web"
	platformMobile = "mobile"

	scopeRUM  = "ouo.rum"
	schemaURL = "https://opentelemetry.io/schemas/client-side-dev/0.1.0-dev"

	maxEvents     = 10000   // per request; the SDKs send 50 to 500
	maxEventBytes = 1 << 20 // the SDKs' own limit is 256 KiB
	maxFuture     = 5 * time.Minute
	ignoredSkew   = time.Minute

	contextPrefix = "ouo.datadog.context."
)

// translator turns accepted requests into ouo records (spec sections 4 to 9).
// Only the one worker calls it.
type translator struct {
	limit    int64
	sessions *sessions
	count    func(p *project, typ string, translated bool)
	drop     func(p *project, reason string)
}

func newTranslator(cfg *Config, count func(*project, string, bool), drop func(*project, string)) *translator {
	return &translator{limit: cfg.MaxTranslateBytes, sessions: newSessions(cfg.State), count: count, drop: drop}
}

func (t *translator) translate(j job) []batch {
	before := t.sweep(j.receivedAt)
	out := &output{project: j.project, info: j.info, observed: j.receivedAt}
	left := budget(t.limit)
	body, err := left.inflate(j.body)
	if err == nil {
		switch j.target.track {
		case "replay":
			err = t.replay(j, body, &left, out)
		case "rum":
			err = t.rum(j, body, out)
		case "logs":
			err = t.logs(j, body, out)
		case "spans":
			err = t.spans(j, body, out)
		}
	}
	if err != nil {
		t.drop(j.project, err.Error())
	}
	return append(before, out.batches...)
}

// sweep reports the views nothing will be added to any more and forgets the
// sessions that are too old, or too many.
func (t *translator) sweep(now time.Time) []batch {
	outs := outputs{}
	for e := t.sessions.pending.Back(); e != nil; e = t.sessions.pending.Back() {
		v := e.Value.(*view)
		if now.Sub(v.updated) < t.sessions.cfg.ViewIdle && t.sessions.pendingBytes <= maxPendingBytes {
			break
		}
		t.finish(v, outs.of(v.sess.project, now))
	}
	for x := t.sessions.stale(now); x != nil; x = t.sessions.stale(now) {
		for _, v := range x.views {
			t.finish(v, outs.of(x.project, now))
		}
		t.sessions.forget(x)
	}
	return outs.batches()
}

// finishAll reports every view that has something to report, on shutdown.
func (t *translator) finishAll() []batch {
	outs := outputs{}
	for e := t.sessions.pending.Back(); e != nil; e = t.sessions.pending.Back() {
		v := e.Value.(*view)
		t.finish(v, outs.of(v.sess.project, time.Now()))
	}
	return outs.batches()
}

// lines splits a body into its events: a JSON array (logs from mobile) or one
// JSON document per line (everything else).
func (t *translator) lines(p *project, body []byte) (out [][]byte, err error) {
	body = bytes.TrimSpace(body)
	if len(body) == 0 {
		return nil, errMalformed
	}
	add := func(line []byte) bool {
		switch {
		case len(line) == 0:
		case len(line) > maxEventBytes:
			t.drop(p, "event_too_large")
		case len(out) == maxEvents:
			t.drop(p, "too_many_events")
			return false
		default:
			out = append(out, line)
		}
		return true
	}
	if body[0] == '[' {
		for _, v := range items(body, maxEvents+1) {
			if !add(v) {
				break
			}
		}
		if len(out) == 0 && !json.Valid(body) {
			return nil, errMalformed
		}
		return out, nil
	}
	for line := range bytes.SplitSeq(body, []byte{'\n'}) {
		if !add(bytes.TrimSpace(line)) {
			break
		}
	}
	return out, nil
}

// rumEvent is what every RUM event has, whatever its type.
type rumEvent struct {
	Type         str      `json:"type"`
	Date         *float64 `json:"date"`
	Source       str      `json:"source"`
	Service      str      `json:"service"`
	Version      str      `json:"version"`
	BuildVersion str      `json:"build_version"`
	DDTags       str      `json:"ddtags"`
	Application  struct {
		ID str `json:"id"`
	} `json:"application"`
	Session struct {
		ID       str   `json:"id"`
		IsActive *bool `json:"is_active"`
	} `json:"session"`
	View struct {
		ID   str `json:"id"`
		URL  str `json:"url"`
		Name str `json:"name"`
	} `json:"view"`
	Usr struct {
		ID          str `json:"id"`
		AnonymousID str `json:"anonymous_id"`
	} `json:"usr"`
	OS struct {
		Name    str `json:"name"`
		Version str `json:"version"`
	} `json:"os"`
	Device struct {
		Model str `json:"model"`
	} `json:"device"`
	Display struct {
		Viewport struct {
			Width  *float64 `json:"width"`
			Height *float64 `json:"height"`
		} `json:"viewport"`
	} `json:"display"`
	Context json.RawMessage `json:"context"`
	DD      struct {
		DocumentVersion *float64 `json:"document_version"`
		TraceID         str      `json:"trace_id"`
		SpanID          str      `json:"span_id"`
		Configuration   struct {
			SessionSampleRate *float64 `json:"session_sample_rate"`
		} `json:"configuration"`
		Action struct {
			Target struct {
				Selector str      `json:"selector"`
				Width    *float64 `json:"width"`
				Height   *float64 `json:"height"`
			} `json:"target"`
			NameSource str `json:"name_source"`
		} `json:"action"`
	} `json:"_dd"`
	Action   json.RawMessage `json:"action"`
	Error    json.RawMessage `json:"error"`
	Resource json.RawMessage `json:"resource"`
	LongTask json.RawMessage `json:"long_task"`
	Vital    json.RawMessage `json:"vital"`
}

// rumTypes are the event types of the rum track (rum-events-format); another
// one is counted as "other". True: translated.
var rumTypes = map[string]bool{
	"view": true, "view_update": true, "action": true, "error": true, "resource": true, "long_task": true, "vital": true,
	"telemetry": false, "transition": false, "execution_context": false, "stream": false, "timeseries": false,
}

func (t *translator) rum(j job, body []byte, out *output) error {
	if t.sessions.duplicate(j.project, "rum", body) {
		return errDuplicate
	}
	lines, err := t.lines(j.project, body)
	if err != nil {
		return err
	}
	// Views first: in a batch they come after what happened in them, and they
	// tell when the session started and what the user was looking at.
	type head struct {
		Type    str      `json:"type"`
		Date    *float64 `json:"date"`
		Session struct {
			ID str `json:"id"`
		} `json:"session"`
	}
	var views, others [][]byte
	starts := map[str]float64{}
	for _, line := range lines {
		var h head
		if decode(line, &h) != nil {
			t.drop(j.project, "malformed")
			continue
		}
		if known, ok := rumTypes[string(h.Type)]; !known {
			if !ok {
				h.Type = "other"
			}
			t.count(j.project, string(h.Type), false)
			continue
		}
		if h.Type != "view" && h.Type != "view_update" {
			others = append(others, line)
			continue
		}
		views = append(views, line)
		if at, ok := starts[h.Session.ID]; h.Date != nil && (!ok || *h.Date < at) {
			starts[h.Session.ID] = *h.Date
		}
	}
	skew := requestSkew(j)
	beacon, _ := rawParam(j.target.rawQuery, "_dd.api")
	var ended []*view
	for _, line := range views {
		if r := t.record(j, line, skew, out); r != nil {
			if v := t.view(r, line, starts[r.ev.Session.ID], beacon == "beacon"); v != nil {
				ended = append(ended, v)
			}
			t.count(j.project, string(r.ev.Type), true)
		}
	}
	for _, v := range ended {
		t.finish(v, out)
	}
	for _, line := range others {
		r := t.record(j, line, skew, out)
		if r == nil {
			continue
		}
		translated := true
		switch r.ev.Type {
		case "action":
			r.action()
		case "error":
			r.error()
		case "resource":
			translated = r.resource()
		case "long_task":
			r.longTask()
		case "vital":
			r.vital()
		}
		t.count(j.project, string(r.ev.Type), translated)
	}
	return nil
}

var errDuplicate = errors.New("duplicate")

// requestSkew is how far the device's clock was behind ours when it sent the
// request; the browser SDK writes its time into the query of rum requests.
func requestSkew(j job) *time.Duration {
	v, _ := rawParam(j.target.rawQuery, "batch_time")
	ms, err := strconv.ParseFloat(v, 64)
	if err != nil {
		return nil
	}
	sent := epoch(&ms)
	if sent.IsZero() {
		return nil
	}
	d := j.receivedAt.Sub(sent)
	if d.Abs() < ignoredSkew {
		d = 0
	}
	return &d
}

// about is who and what a record is about.
type about struct {
	res    resource
	viewID string
	url    string // web, sanitised
	screen string // mobile
	user   string
}

// record is the translation of one event.
type record struct {
	about
	t    *translator
	out  *output
	ev   *rumEvent
	line []byte
	sess *session // nil: the event has none
	at   time.Time
	id   string // the event's own id
}

func (t *translator) record(j job, line []byte, skew *time.Duration, out *output) *record {
	ev := &rumEvent{}
	if decode(line, ev) != nil {
		t.drop(j.project, "malformed")
		return nil
	}
	r := &record{t: t, out: out, ev: ev, line: line, sess: t.sessions.get(j.project, string(ev.Session.ID), j.receivedAt)}
	if r.sess != nil && skew != nil {
		r.sess.skew = *skew
	}
	if id := string(ev.Usr.AnonymousID); id != "" && r.sess != nil && r.sess.device == "" && !r.sess.started.IsZero() {
		t.sessions.start(r.sess, id, r.sess.started) // iOS does not know the device yet when a session starts
	}
	r.at = r.clock(ev.Date)
	r.viewID, r.user = hexID(string(ev.View.ID)), truncate(string(ev.Usr.ID), maxNameBytes)
	r.res = j.resource(ev)
	if r.web() {
		r.url = sanitizeURL(string(ev.View.URL))
	} else if !hiddenView(string(ev.View.Name)) {
		r.screen = truncate(string(ev.View.Name), maxNameBytes)
	}
	return r
}

func (r *record) web() bool { return r.res.platform == platformWeb }

// clock reads a time of the device's clock, corrected when that clock is known
// to be wrong. Without a time, or with one far ahead of the receipt, it is the receipt.
func (r *record) clock(ms *float64) time.Time {
	at := epoch(ms)
	if at.IsZero() {
		return r.out.observed
	}
	if r.sess != nil {
		at = at.Add(r.sess.skew)
	}
	if at.Sub(r.out.observed) > maxFuture {
		return r.out.observed
	}
	return at
}

// emit adds a record at the event's time.
func (r *record) emit(name string, sev plog.SeverityNumber) plog.LogRecord {
	lr := r.out.event(r.about, r.sess, name, r.at, sev)
	putStr(lr.Attributes(), "ouo.datadog.event_id", r.id)
	return lr
}

// custom adds a record that is no event of ouo's own.
func (r *record) custom(name string) plog.LogRecord {
	name = truncate(name, maxNameBytes)
	if name == "" || reservedName(name) {
		name = "datadog." + firstString(name, "custom")
	}
	lr := r.emit(name, plog.SeverityNumberInfo)
	lr.Attributes().PutBool("ouo.event.custom", true)
	r.context(lr.Attributes())
	return lr
}

// context copies what the app added to its event.
func (r *record) context(a pcommon.Map) {
	if r.out.project.copyContext() {
		putScalars(a, contextPrefix, r.ev.Context, nil)
	}
}

// reservedName reports whether readers would take an app's event for one of
// ouo's own: an app's "exception" event is not a crash.
func reservedName(name string) bool {
	if slices.Contains([]string{"exception", "navigation", "log", "console"}, name) {
		return true
	}
	return slices.ContainsFunc([]string{"session.", "ouo.", "browser.", "app.", "ui.", "http."}, func(p string) bool { return strings.HasPrefix(name, p) })
}

// action types of the mobile SDKs that are touches.
var gestures = map[string]struct{ name, word string }{
	"tap": {"tap", "Tap"}, "click": {"tap", "Tap"}, "swipe": {"swipe", "Swipe"}, "scroll": {"scroll", "Scroll"},
}

func (r *record) action() {
	var act struct {
		ID          str      `json:"id"`
		Type        str      `json:"type"`
		LoadingTime *float64 `json:"loading_time"`
		Target      struct {
			Name str `json:"name"`
		} `json:"target"`
		Frustration struct {
			Type json.RawMessage `json:"type"`
		} `json:"frustration"`
	}
	_ = decode(r.ev.Action, &act)
	r.id = string(act.ID)
	name, gesture := string(act.Target.Name), gestures[string(act.Type)]
	if r.sess != nil && act.Type != "application_start" && r.at.After(r.sess.lastActive) {
		r.sess.lastActive = r.at
	}
	var target func(pcommon.Map)
	switch {
	case act.Type == "application_start":
		r.appStart("cold", act.LoadingTime)
		return
	case r.web() && act.Type == "click":
		target = func(a pcommon.Map) {
			putStr(a, "browser.css_selector", truncate(string(r.ev.DD.Action.Target.Selector), maxAttrBytes))
			if r.ev.DD.Action.NameSource == "custom_attribute" {
				putStr(a, "ouo.datadog.action.name", truncate(name, maxNameBytes)) // the app's own, not the element's text
			}
			putNum(a, "ouo.viewport.width", r.ev.Display.Viewport.Width)
			putNum(a, "ouo.viewport.height", r.ev.Display.Viewport.Height)
		}
		target(r.emit("browser.user_action.click", plog.SeverityNumberInfo).Attributes())
	case !r.web() && gesture.name != "":
		name = r.targetName(name)
		target = func(a pcommon.Map) { a.PutStr("ouo.ui.target", name) }
		lr := r.emit("ui.tap", plog.SeverityNumberInfo)
		target(lr.Attributes())
		lr.Attributes().PutStr("ouo.ui.gesture", gesture.name)
		text := gesture.word + " " + name
		if r.screen != "" {
			text += " on " + r.screen
		}
		lr.Body().SetStr(text)
	case act.Type == "custom":
		r.custom(name)
		return
	default: // back, and what a later SDK adds
		r.custom("datadog.action." + truncate(string(act.Type), maxNameBytes/2))
		return
	}
	for _, raw := range items(act.Frustration.Type, 8) {
		var typ str
		_ = json.Unmarshal(raw, &typ)
		kind, _, ok := strings.Cut(string(typ), "_") // rage_click, dead_click, error_tap ...
		if !ok || kind != "rage" && kind != "dead" && kind != "error" {
			continue
		}
		a := r.emit("ouo.user_action.frustration", plog.SeverityNumberInfo).Attributes()
		a.PutStr("ouo.user_action.frustration.type", kind)
		target(a)
	}
}

// targetName is the touched element. Flutter appends the element's text, as
// in "ElevatedButton(Pay 25 EUR)"; iOS names a class and an id. Android leaves
// the name empty unless the app gives one, and has the id beside the action.
func (r *record) targetName(name string) string {
	if r.ev.Source == "flutter" {
		name, _, _ = strings.Cut(name, "(")
	}
	var target struct {
		ResourceID str `json:"action.target.resource_id"`
		Class      str `json:"action.target.classname"`
	}
	if name == "" {
		_ = decode(r.line, &target)
		if strings.HasPrefix(string(target.ResourceID), "0x") { // a view without an id, or one with no name
			target.ResourceID = ""
		}
	}
	return firstString(truncate(firstString(name, string(target.ResourceID), string(target.Class)), maxNameBytes), "unknown")
}

// appStart emits ouo.app.start, at most once per session (mobile-vitals.md).
func (r *record) appStart(typ string, ns *float64) {
	if ns == nil || *ns < 0 || *ns > float64(time.Hour) || r.sess != nil && r.sess.appStarted {
		return
	}
	if r.sess != nil {
		r.sess.appStarted = true
	}
	r.at = r.at.Add(time.Duration(*ns)) // vitals are stamped at the end of what they measure
	a := r.emit("ouo.app.start", plog.SeverityNumberInfo).Attributes()
	a.PutStr("ouo.app.start.type", typ)
	putMs(a, "ouo.app.start.duration_ms", ns)
	a.PutStr("ouo.vital.source", "datadog")
}

func (r *record) longTask() {
	var task struct {
		ID       str      `json:"id"`
		Type     str      `json:"entry_type"`
		Duration *float64 `json:"duration"`
		Blocking *float64 `json:"blocking_duration"`
	}
	_ = decode(r.ev.LongTask, &task)
	r.id = string(task.ID)
	a := r.custom("datadog.long_task").Attributes()
	putMs(a, "ouo.datadog.duration_ms", task.Duration)
	putMs(a, "ouo.datadog.blocking_duration_ms", task.Blocking)
	putStr(a, "ouo.datadog.long_task.type", truncate(string(task.Type), maxNameBytes))
}

func (r *record) vital() {
	var v struct {
		ID          str      `json:"id"`
		Type        str      `json:"type"`
		Name        str      `json:"name"`
		Duration    *float64 `json:"duration"`
		Metric      str      `json:"app_launch_metric"`
		StartupType str      `json:"startup_type"`
		StepType    str      `json:"step_type"`
		Operation   str      `json:"operation_key"`
		Failure     str      `json:"failure_reason"`
	}
	_ = decode(r.ev.Vital, &v)
	r.id = string(v.ID)
	if v.Type == "app_launch" && v.Metric == "ttid" {
		typ, _, _ := strings.Cut(string(v.StartupType), "_") // cold_start, warm_start
		if typ != "warm" {
			typ = "cold"
		}
		r.appStart(typ, v.Duration)
		return
	}
	name := string(v.Name)
	if v.Type == "app_launch" {
		name = "datadog.app_launch." + truncate(string(v.Metric), maxNameBytes/2)
	}
	a := r.custom(name).Attributes()
	putStr(a, "ouo.datadog.vital.type", truncate(string(v.Type), maxNameBytes))
	putMs(a, "ouo.datadog.duration_ms", v.Duration)
	putStr(a, "ouo.datadog.operation.step", truncate(string(v.StepType), maxNameBytes))
	putStr(a, "ouo.datadog.operation.key", truncate(string(v.Operation), maxNameBytes))
	putStr(a, "ouo.datadog.operation.failure_reason", truncate(string(v.Failure), maxNameBytes))
}

// resource is what distinguishes the resources of one project.
type resource struct {
	platform, source, sdkVersion, service, version, build, env, osName, osVersion, model string
}

// resource reads what an event says about the app that sent it.
func (j job) resource(ev *rumEvent) resource {
	source := firstString(string(ev.Source), j.source)
	res := newResource(source, string(ev.DDTags))
	short := func(s str) string { return truncate(string(s), maxNameBytes) }
	res.service = firstString(j.project.ServiceName, short(ev.Service), res.service, "unknown_service")
	res.version = firstString(short(ev.Version), res.version)
	res.sdkVersion = firstString(res.sdkVersion, j.sdkVersion)
	res.osName, res.osVersion = short(ev.OS.Name), short(ev.OS.Version)
	if res.platform == platformMobile {
		res.build, res.model = short(ev.BuildVersion), short(ev.Device.Model)
	}
	return res
}

func newResource(source, ddtags string) resource {
	res := resource{platform: platformMobile, source: truncate(firstString(source, "browser"), 32)}
	if res.source == "browser" {
		res.platform = platformWeb
	}
	for tag := range strings.SplitSeq(truncate(ddtags, 4<<10), ",") {
		switch k, v, _ := strings.Cut(tag, ":"); k {
		case "env":
			res.env = truncate(v, maxNameBytes)
		case "service":
			res.service = truncate(v, maxNameBytes)
		case "version":
			res.version = truncate(v, maxNameBytes)
		case "sdk_version":
			res.sdkVersion = truncate(v, maxNameBytes)
		}
	}
	return res
}

func (res resource) put(a pcommon.Map, p *project) {
	a.PutStr("service.name", res.service)
	a.PutStr("ouo.project.id", p.OuoProjectID)
	a.PutStr("ouo.platform", res.platform)
	a.PutStr("ouo.rum.mode", "datadog")
	a.PutStr("telemetry.sdk.name", "datadog-"+res.source)
	putStr(a, "telemetry.sdk.version", res.sdkVersion)
	putStr(a, "service.version", res.version)
	putStr(a, "ouo.app.build", res.build)
	putStr(a, "deployment.environment.name", res.env)
	putStr(a, "os.name", res.osName)
	putStr(a, "os.version", res.osVersion)
	putStr(a, "device.model.identifier", res.model)
}

// batch is one export: log records or spans.
type batch struct {
	project *project
	info    client.Info
	logs    plog.Logs
	traces  ptrace.Traces
	isSpans bool
}

// maxBatchBytes cuts a request with much replay into several exports: Muninn
// takes at most 16 MiB in one.
const maxBatchBytes = 8 << 20

// output collects the records of one project, grouped by resource and scope.
type output struct {
	project  *project
	info     client.Info
	observed time.Time
	batches  []batch
	groups   map[group]plog.LogRecordSlice
	logs     plog.Logs // the batch the groups are in
	spans    map[resource]ptrace.SpanSlice
	traces   ptrace.Traces
	bytes    int
}

type group struct {
	res   resource
	scope string
}

// outputs are those of a sweep, which is about several projects.
type outputs map[*project]*output

func (o outputs) of(p *project, now time.Time) *output {
	if o[p] == nil {
		o[p] = &output{project: p, info: client.Info{Auth: projectAuth(p.OuoProjectID)}, observed: now}
	}
	return o[p]
}

func (o outputs) batches() (all []batch) {
	for _, out := range o {
		all = append(all, out.batches...)
	}
	return all
}

// reserve starts a new batch when n more bytes do not fit in the current one.
func (o *output) reserve(n int) {
	if o.bytes > 0 && o.bytes+n > maxBatchBytes {
		o.groups, o.bytes = nil, 0
	}
	o.bytes += n
}

func (o *output) record(res resource, scope string) plog.LogRecord {
	if o.groups == nil {
		o.groups = map[group]plog.LogRecordSlice{}
		o.logs = plog.NewLogs()
		o.batches = append(o.batches, batch{project: o.project, info: o.info, logs: o.logs})
	}
	g := group{res, scope}
	lrs, ok := o.groups[g]
	if !ok {
		rl := o.logs.ResourceLogs().AppendEmpty()
		res.put(rl.Resource().Attributes(), o.project)
		sl := rl.ScopeLogs().AppendEmpty()
		sl.Scope().SetName(scope)
		if scope == scopeRUM {
			sl.SetSchemaUrl(schemaURL)
		}
		lrs = sl.LogRecords()
		o.groups[g] = lrs
	}
	lr := lrs.AppendEmpty()
	lr.SetObservedTimestamp(pcommon.NewTimestampFromTime(o.observed))
	return lr
}

func (o *output) span(res resource) ptrace.Span {
	if o.spans == nil {
		o.spans, o.traces = map[resource]ptrace.SpanSlice{}, ptrace.NewTraces()
		o.batches = append(o.batches, batch{project: o.project, info: o.info, traces: o.traces, isSpans: true})
	}
	spans, ok := o.spans[res]
	if !ok {
		rs := o.traces.ResourceSpans().AppendEmpty()
		res.put(rs.Resource().Attributes(), o.project)
		ss := rs.ScopeSpans().AppendEmpty()
		ss.Scope().SetName(scopeRUM)
		ss.SetSchemaUrl(schemaURL)
		spans = ss.Spans()
		o.spans[res] = spans
	}
	return spans.AppendEmpty()
}

// event adds a log record with the attributes every record has (spec section 5).
func (o *output) event(who about, sess *session, name string, at time.Time, sev plog.SeverityNumber) plog.LogRecord {
	lr := o.record(who.res, scopeRUM)
	lr.SetEventName(name)
	lr.SetTimestamp(pcommon.NewTimestampFromTime(at))
	lr.SetSeverityNumber(sev)
	lr.SetSeverityText(severityText[sev])
	a := lr.Attributes()
	a.PutStr("event.name", name)
	who.put(a, sess)
	if who.res.platform == platformMobile {
		lr.Body().SetStr(name)
	}
	return lr
}

// put writes the identifiers records and spans share.
func (who about) put(a pcommon.Map, sess *session) {
	if sess != nil {
		a.PutStr("session.id", sess.id)
	} else {
		a.PutStr("ouo.datadog.session_match", "none")
	}
	putStr(a, "ouo.view.id", who.viewID)
	if who.res.platform == platformWeb {
		putStr(a, "enduser.id", who.user)
		putStr(a, "browser.document.url.full", who.url)
	} else {
		putStr(a, "user.id", who.user)
		putStr(a, "app.screen.name", who.screen)
	}
}

var severityText = map[plog.SeverityNumber]string{
	plog.SeverityNumberDebug: "DEBUG", plog.SeverityNumberInfo: "INFO", plog.SeverityNumberWarn: "WARN",
	plog.SeverityNumberError: "ERROR", plog.SeverityNumberFatal: "FATAL",
}

// epoch reads a time in ms since 1970; zero when it is none.
func epoch(ms *float64) time.Time {
	if ms == nil || !(*ms > 0) || *ms > 1e14 {
		return time.Time{}
	}
	return time.UnixMicro(int64(*ms * 1000)).UTC()
}
