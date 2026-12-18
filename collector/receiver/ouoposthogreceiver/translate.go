package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
)

const (
	platformWeb    = "web"
	platformMobile = "mobile"

	scopeRUM  = "ouo.rum"
	schemaURL = "https://opentelemetry.io/schemas/client-side-dev/0.1.0-dev"

	maxProps        = 32
	maxPropBytes    = 1 << 10
	maxNameBytes    = 128
	maxFuture       = 23 * time.Hour // PostHog's own bound on a timestamp ahead of receipt
	maxStartAge     = 24 * time.Hour // PostHog ends every session after a day
	ignoredSkew     = time.Minute
	propPrefix      = "ouo.posthog.prop."
	posthogPrefix   = "posthog."
	autocaptureName = "posthog.autocapture."
)

// translator turns capture requests into ouo records (spec sections 4 to 9).
// Only the one worker calls it.
type translator struct {
	limit    int64
	sessions *sessions
	count    func(p *project, event string, translated bool)
	drop     func(p *project, reason string)
}

func newTranslator(cfg *Config, count func(*project, string, bool), drop func(*project, string)) *translator {
	return &translator{limit: cfg.MaxTranslateBytes, sessions: newSessions(cfg.State, time.Now()), count: count, drop: drop}
}

// phEvent is a PostHog event of any generation of the API: V1 moved the
// session and window ids from the properties to the event.
type phEvent struct {
	props      // the event's own fields
	properties props
}

func parseEvent(raw json.RawMessage) (ev phEvent, ok bool) {
	if ev.props, ok = fields(raw); !ok {
		return ev, false
	}
	if p := ev.props["properties"]; len(p) > 0 && string(p) != "null" {
		ev.properties, ok = fields(p)
	}
	return ev, ok
}

// token is the project token the event itself names.
func (ev phEvent) token() string {
	return firstString(ev.str("api_key"), ev.str("token"), ev.properties.str("token"))
}

type props map[string]json.RawMessage

func (p props) str(k string) string { return rawString(p[k]) }

func (p props) num(k string) (float64, bool) {
	f, err := strconv.ParseFloat(rawString(p[k]), 64)
	return f, err == nil && !math.IsInf(f, 0) && !math.IsNaN(f)
}

var errMalformed = errors.New("malformed body")

// parseEvents returns the events of a body (of too many, maxEvents+1), the
// request's sent_at when the body has it, and whether an envelope or the V1
// request named the project, so that the events do not have to.
func parseEvents(text []byte) (events []json.RawMessage, sent time.Time, envelope bool, err error) {
	if !json.Valid(text) {
		return nil, sent, false, errMalformed
	}
	if text = bytes.TrimSpace(text); text[0] == '[' {
		return items(text, maxEvents+1), sent, false, nil
	}
	env, ok := fields(text)
	if !ok {
		return nil, sent, false, errMalformed
	}
	switch batch := env["batch"]; {
	case len(batch) == 0 || string(batch) == "null":
		events = []json.RawMessage{text}
	case batch[0] == '[':
		events = items(batch, maxEvents+1)
	default:
		return nil, sent, false, errMalformed
	}
	return events, parseTime(env.str("sent_at")), firstString(env.str("api_key"), env.str("token"), env.str("created_at")) != "", nil
}

func (t *translator) translate(j job) []plog.Logs {
	text, err := readBody(j.body, j.query, j.encoding, t.limit)
	if err != nil {
		reason := "encoding"
		if errors.Is(err, errTooLarge) {
			reason = "too_large"
		}
		t.drop(j.project, reason)
		return nil
	}
	out := &output{project: j.project, observed: j.receivedAt}
	if j.class == classLogs {
		t.logs(j, text, out)
		return out.batches
	}
	if j.class == classReplay && slices.Contains(j.answer.QuotaLimited, "recordings") {
		t.drop(j.project, "quota_limited")
		return nil
	}
	raws, sent, envelope, err := parseEvents(text)
	if err != nil {
		t.drop(j.project, "malformed")
		return nil
	}
	if len(raws) > maxEvents {
		t.drop(j.project, "too_many_events")
		raws = raws[:maxEvents]
	}
	if !envelope {
		// Every event names the project; PostHog rejects a mix.
		for _, raw := range raws {
			if ev, _ := parseEvent(raw); ev.token() != "" && ev.token() != j.token {
				t.drop(j.project, "malformed")
				return nil
			}
		}
	}
	if sent.IsZero() {
		sent = j.sentAt
	}
	for _, raw := range raws { // one at a time: parsed, an event is many times its size
		if ev, ok := parseEvent(raw); ok {
			t.event(j, ev, sent, out)
		} else {
			t.drop(j.project, "malformed")
		}
	}
	return out.batches
}

// record is the translation of one event: who and when it is about, and where
// its records go.
type record struct {
	t          *translator
	out        *output
	res        resource
	sess       *session
	at         time.Time // the event's time, corrected
	skew       time.Duration
	distinct   string
	identified bool
	uuid       string
	windowID   string
	viewID     string // web
	url        string // web, sanitised
	translated bool
}

func (r *record) web() bool { return r.res.platform == platformWeb }

func (t *translator) event(j job, ev phEvent, sent time.Time, out *output) {
	p, name := ev.properties, ev.str("event")
	r := &record{t: t, out: out}
	defer func() { t.count(j.project, eventLabel(name), r.translated) }()

	// PostHog did not take this one; a resend, if any, comes with its own answer.
	if res := j.answer.Results[ev.str("uuid")].Result; res == "drop" || res == "retry" {
		t.drop(j.project, "not_accepted")
		return
	}
	r.res = eventResource(p, name)
	if r.res.platform == "" {
		t.drop(j.project, "lib")
		return
	}
	r.uuid = ev.str("uuid")
	r.distinct = firstString(ev.str("distinct_id"), p.str("distinct_id"))
	r.identified = string(p["$is_identified"]) == "true"
	r.windowID = firstString(ev.str("window_id"), p.str("$window_id"))
	if r.web() {
		r.viewID = hexID(p.str("$pageview_id"))
		r.url = sanitizeURL(p.str("$current_url"))
	}

	if s := parseTime(ev.str("sent_at")); !s.IsZero() {
		sent = s
	}
	var options struct {
		NoSkew bool `json:"disable_skew_correction"`
	}
	_ = json.Unmarshal(ev.props["options"], &options)
	if !sent.IsZero() && !options.NoSkew {
		r.skew = j.receivedAt.Sub(sent)
	}
	r.at = j.receivedAt
	if ts := parseTime(ev.str("timestamp")); !ts.IsZero() {
		r.at = r.clock(ts)
	} else if ms, err := strconv.ParseFloat(ev.str("offset"), 64); err == nil && ms > 0 && ms < 1e12 {
		r.at = j.receivedAt.Add(-time.Duration(ms) * time.Millisecond)
	}

	rawSession := firstString(ev.str("session_id"), p.str("$session_id"))
	skew := r.skew
	if ahead := r.at.Sub(j.receivedAt); ahead > 0 {
		skew -= ahead // a device clock ahead of ours that no sent_at corrected
	}
	r.sess = t.sessions.get(j.project.OuoProjectID, rawSession, r.distinct, j.receivedAt, skew)
	if t.sessions.duplicate(r.sess, r.uuid) {
		t.drop(j.project, "duplicate")
		return
	}

	switch {
	case name == "$snapshot":
		r.snapshot(p, rawSession)
	case name == "$exception":
		r.exception(p)
	case name == "$pageview" && r.web():
		r.pageview(p)
	case name == "$screen" && !r.web():
		r.screen(p)
	case name == "$autocapture":
		r.autocapture(p)
	case name == "$rageclick":
		r.frustration(p, "rage")
	case name == "$dead_click":
		r.frustration(p, "dead")
	case name == "$web_vitals" && r.web():
		r.webVitals(p)
	case !r.web() && lifecycleStates[name] != "":
		r.lifecycle(lifecycleStates[name])
	case name != "" && !strings.HasPrefix(name, "$"):
		r.custom(name, p, j.project.copyProperties())
	}
}

// clock corrects a time of the device's clock by PostHog's own rule when the
// clock is wrong by more than ignoredSkew. Less is mostly network time, and it
// differs per request: applied, it would reorder a session's events and move
// them against its recording, whose times are the device's. A time far ahead of
// the receipt is the receipt.
func (r *record) clock(ts time.Time) time.Time {
	if r.skew.Abs() >= ignoredSkew {
		ts = ts.Add(r.skew)
	}
	if ts.Sub(r.out.observed) > maxFuture {
		return r.out.observed
	}
	return ts
}

// emit adds a record with the attributes every record has (spec section 5),
// after the session's session.start when it is the session's first.
func (r *record) emit(name string, at time.Time, sev plog.SeverityNumber) plog.LogRecord {
	r.startSession()
	return r.add(name, at, sev)
}

func (r *record) add(name string, at time.Time, sev plog.SeverityNumber) plog.LogRecord {
	r.translated = true
	lr := r.out.record(r.res, scopeRUM)
	lr.SetEventName(name)
	lr.SetTimestamp(pcommon.NewTimestampFromTime(at))
	lr.SetSeverityNumber(sev)
	lr.SetSeverityText(severityText[sev])
	a := lr.Attributes()
	a.PutStr("event.name", name)
	if r.sess.id != "" {
		a.PutStr("session.id", r.sess.id)
	} else {
		a.PutStr("ouo.posthog.session_match", "none")
	}
	userKey := "user.id"
	if r.web() {
		userKey = "enduser.id"
		putStr(a, "ouo.view.id", r.viewID)
		putStr(a, "browser.document.url.full", r.url)
		putStr(a, "ouo.posthog.window_id", r.windowID)
	} else {
		lr.Body().SetStr(name)
	}
	if r.identified {
		putStr(a, userKey, r.distinct)
	}
	putStr(a, "ouo.posthog.distinct_id", r.distinct)
	putStr(a, "ouo.posthog.event_uuid", r.uuid)
	return lr
}

// startSession emits session.start once per session (spec section 6): at the
// time its UUIDv7 carries when that is plausible, else at the event.
func (r *record) startSession() {
	x := r.sess
	if x.id == "" || !x.started.IsZero() {
		return
	}
	start := x.idTime
	if !start.IsZero() && r.skew.Abs() < ignoredSkew {
		// As clock does: a second session.start after a restart then has the same
		// timestamp.
		start = x.rawIDTime
	}
	if start.IsZero() || start.After(r.at) || r.at.Sub(start) > maxStartAge {
		start = r.at
	}
	previous := r.t.sessions.start(x, start)
	a := r.add("session.start", start, plog.SeverityNumberInfo).Attributes()
	a.PutInt("ouo.session.started_at", start.UnixMilli())
	putStr(a, "session.previous_id", previous)
}

func (r *record) pageview(p props) {
	a := r.emit("browser.navigation", r.at, plog.SeverityNumberInfo).Attributes()
	putStr(a, "url.full", r.url)
	// posthog-js names the previous pageview of the same page load only.
	a.PutBool("browser.navigation.same_document", p.str("$prev_pageview_pathname") != "")
}

func (r *record) screen(p props) {
	name := p.str("$screen_name")
	if name == "" {
		return
	}
	name = truncate(name, maxNameBytes)
	from := r.sess.screen
	r.sess.screen = strings.Clone(name) // without the rest of a long one
	a := r.emit("navigation", r.at, plog.SeverityNumberInfo).Attributes()
	a.PutStr("url.path", screenPath(name))
	a.PutStr("ouo.navigation.kind", "screen")
	if from != "" && from != name {
		a.PutStr("ouo.navigation.from", screenPath(from))
	}
}

func screenPath(name string) string { return "/" + strings.TrimPrefix(name, "/") }

// tapGestures maps $event_type to ouo.ui.gesture. Other types (change, submit,
// toggle, scroll, pinch ...) are not touches the mobile SDKs record.
var tapGestures = map[string]string{
	"touch": "tap", "click": "tap", "tap": "tap", "primary_action": "tap", "menu_action": "tap",
	"long_press": "long_press", "swipe": "swipe",
}

var gestureWords = map[string]string{"tap": "Tap", "long_press": "Long press", "swipe": "Swipe"}

func (r *record) autocapture(p props) {
	typ, els := firstString(p.str("$event_type"), "unknown"), p.elements()
	if r.web() {
		name := "browser.user_action.click"
		if typ != "click" {
			name = autocaptureName + truncate(typ, 64)
		}
		lr := r.emit(name, r.at, plog.SeverityNumberInfo)
		if typ != "click" {
			lr.Attributes().PutBool("ouo.event.custom", true)
		}
		clickAttributes(lr.Attributes(), p, els)
		return
	}
	gesture := tapGestures[typ]
	if gesture == "" {
		lr := r.emit(autocaptureName+truncate(typ, 64), r.at, plog.SeverityNumberInfo)
		lr.Attributes().PutBool("ouo.event.custom", true)
		r.tapAttributes(lr.Attributes(), p, els)
		return
	}
	lr := r.emit("ui.tap", r.at, plog.SeverityNumberInfo)
	target, view, screen := r.tapAttributes(lr.Attributes(), p, els)
	lr.Attributes().PutStr("ouo.ui.gesture", gesture)
	body := gestureWords[gesture] + " " + target
	if view != "" && view != target {
		body += " (" + view + ")"
	}
	if screen != "" {
		body += " on " + screen
	}
	lr.Body().SetStr(body)
}

func clickAttributes(a pcommon.Map, p props, els []element) {
	els = clickTarget(els)
	if len(els) > 0 {
		a.PutStr("browser.tag_name", els[0].tag)
		a.PutStr("browser.css_selector", cssSelector(els))
	}
	for from, to := range map[string]string{"$viewport_width": "ouo.viewport.width", "$viewport_height": "ouo.viewport.height"} {
		if n, ok := p.num(from); ok {
			a.PutInt(to, int64(n))
		}
	}
}

// tapAttributes names the touched element: the nearest one the app gave an id,
// else its type. Never its text.
func (r *record) tapAttributes(a pcommon.Map, p props, els []element) (target, view, screen string) {
	var path []string
	for _, e := range els {
		target = firstString(target, truncate(e.id, maxNameBytes))
		if len(path) < 6 && e.tag != "" {
			path = append(path, e.tag)
		}
	}
	if len(els) > 0 {
		view = els[0].tag
	}
	target = firstString(target, view, "unknown")
	a.PutStr("ouo.ui.target", target)
	putStr(a, "ouo.ui.view_type", view)
	slices.Reverse(path)
	if s := strings.Join(path, " > "); s != target {
		putStr(a, "ouo.ui.path", s)
	}
	screen = firstString(p.str("$screen_name"), r.sess.screen)
	putStr(a, "app.screen.name", screen)
	return target, view, screen
}

func (r *record) frustration(p props, typ string) {
	a := r.emit("ouo.user_action.frustration", r.at, plog.SeverityNumberInfo).Attributes()
	a.PutStr("ouo.user_action.frustration.type", typ)
	if r.web() {
		clickAttributes(a, p, p.elements())
	} else {
		r.tapAttributes(a, p, p.elements())
	}
}

// webVitals makes one record per vital of a $web_vitals event.
func (r *record) webVitals(p props) {
	for _, vital := range []string{"FCP", "LCP", "CLS", "INP"} {
		value, ok := p.num("$web_vitals_" + vital + "_value")
		var ev struct {
			ID             flexString      `json:"id"`
			Rating         flexString      `json:"rating"`
			NavigationType flexString      `json:"navigationType"`
			Timestamp      flexString      `json:"timestamp"`
			Attribution    json.RawMessage `json:"attribution"`
		}
		_ = json.Unmarshal(p["$web_vitals_"+vital+"_event"], &ev)
		if !ok {
			continue
		}
		at := r.at
		if ts := parseTime(string(ev.Timestamp)); !ts.IsZero() {
			at = r.clock(ts)
		}
		a := r.emit("browser.web_vital", at, plog.SeverityNumberInfo).Attributes()
		const prefix = "browser.web_vital."
		a.PutStr(prefix+"name", strings.ToLower(vital))
		a.PutDouble(prefix+"value", value)
		// posthog-js reports each vital once, with its final value, as ouo does.
		a.PutDouble(prefix+"delta", value)
		putStr(a, prefix+"id", string(ev.ID))
		putStr(a, prefix+"rating", string(ev.Rating))
		putStr(a, prefix+"navigation_type", string(ev.NavigationType))
		if vital != "INP" {
			continue
		}
		attribution, _ := fields(ev.Attribution)
		putStr(a, prefix+"attribution.interaction_target", cleanSelector(attribution.str("interactionTarget")))
		putStr(a, prefix+"attribution.interaction_type", attribution.str("interactionType"))
		for from, to := range map[string]string{"inputDelay": "input_delay", "processingDuration": "processing_duration", "presentationDelay": "presentation_delay"} {
			if n, ok := attribution.num(from); ok {
				a.PutDouble(prefix+"attribution."+to, n)
			}
		}
	}
}

var lifecycleStates = map[string]string{
	"Application Opened": "foreground", "Application Became Active": "foreground", "Application Backgrounded": "background",
}

// lifecycle emits app.lifecycle on a change only, as the mobile SDKs do.
func (r *record) lifecycle(state string) {
	if r.sess.appState == state {
		return
	}
	r.sess.appState = state
	lr := r.emit("app.lifecycle", r.at, plog.SeverityNumberInfo)
	lr.Attributes().PutStr("ouo.app.state", state)
	lr.Body().SetStr("app " + state)
}

// custom translates an event of the app's own (spec section 7.6).
func (r *record) custom(name string, p props, copyProperties bool) {
	name = truncate(name, maxNameBytes)
	if reservedName(name) {
		name = posthogPrefix + name
	}
	a := r.emit(name, r.at, plog.SeverityNumberInfo).Attributes()
	a.PutBool("ouo.event.custom", true)
	if copyProperties {
		copyProps(a, p)
	}
}

// reservedName reports whether readers would take an app's event for one of
// ouo's own: an app's "exception" event is not a crash.
func reservedName(name string) bool {
	switch name {
	case "exception", "navigation", "log", "console":
		return true
	}
	for _, p := range []string{"session.", "ouo.", "browser.", "app.", "ui."} {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// copyProps copies scalar app properties: at most 32, in key order.
func copyProps(a pcommon.Map, p props) {
	n := 0
	for _, k := range slices.Sorted(maps.Keys(p)) {
		if strings.HasPrefix(k, "$") || k == "token" || k == "distinct_id" || k == "" {
			continue
		}
		var v any
		_ = json.Unmarshal(p[k], &v)
		key := propPrefix + truncate(k, maxNameBytes)
		switch v := v.(type) {
		case string:
			a.PutStr(key, truncate(v, maxPropBytes))
		case bool:
			a.PutBool(key, v)
		case float64:
			if i, err := strconv.ParseInt(string(p[k]), 10, 64); err == nil {
				a.PutInt(key, i)
			} else {
				a.PutDouble(key, v)
			}
		default:
			continue
		}
		if n++; n == maxProps {
			return
		}
	}
}

// knownEvents are the names the event metric shows; an app or an attacker may
// send any other `$` name.
var knownEvents = []string{
	"$snapshot", "$exception", "$pageview", "$pageleave", "$screen", "$autocapture", "$rageclick", "$dead_click",
	"$web_vitals", "$$heatmap", "$identify", "$set", "$create_alias", "$groupidentify", "$feature_flag_called", "$opt_in",
	"$$client_ingestion_warning",
}

func eventLabel(name string) string {
	switch {
	case slices.Contains(knownEvents, name):
		return name
	case name == "" || name[0] == '$':
		return "other"
	}
	return "custom"
}

// resource is what distinguishes the resources of one project.
type resource struct {
	platform, lib, libVersion, appVersion, appBuild, osName, osVersion, model string
}

func eventResource(p props, name string) resource {
	r := resource{
		lib: p.str("$lib"), libVersion: p.str("$lib_version"),
		osName: osName(firstString(p.str("$os_name"), p.str("$os"))), osVersion: p.str("$os_version"),
	}
	r.platform = libPlatform(r.lib)
	if r.lib == "" && name == "$snapshot" {
		// A recording needs no SDK name to be stored.
		r.platform = platformWeb
		if p.str("$snapshot_source") == platformMobile {
			r.platform = platformMobile
		}
	}
	if r.platform == platformMobile {
		r.appVersion, r.appBuild, r.model = p.str("$app_version"), p.str("$app_build"), p.str("$device_model")
	}
	return r
}

func libPlatform(lib string) string {
	switch lib {
	case "web":
		return platformWeb
	case "posthog-ios", "posthog-android", "posthog-react-native", "posthog-flutter":
		return platformMobile
	}
	return ""
}

// osName writes the names the ouo SDKs use.
func osName(s string) string {
	switch s {
	case "Mac OS X":
		return "macOS"
	case "Chrome OS":
		return "ChromeOS"
	}
	return s
}

// maxBatchBytes cuts a request with much replay into several exports: Muninn
// takes at most 16 MiB in one.
const maxBatchBytes = 8 << 20

// output collects the records of one request, grouped by resource and scope.
type output struct {
	project  *project
	observed time.Time
	batches  []plog.Logs
	groups   map[group]plog.LogRecordSlice
	bytes    int
	inflated int64 // recording, against gzip bombs
}

type group struct {
	res   resource
	scope string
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
		o.batches = append(o.batches, plog.NewLogs())
	}
	g := group{res, scope}
	lrs, ok := o.groups[g]
	if !ok {
		rl := o.batches[len(o.batches)-1].ResourceLogs().AppendEmpty()
		a := rl.Resource().Attributes()
		a.PutStr("service.name", o.project.ServiceName)
		a.PutStr("ouo.project.id", o.project.OuoProjectID)
		a.PutStr("ouo.platform", res.platform)
		a.PutStr("ouo.rum.mode", "posthog")
		putStr(a, "telemetry.sdk.name", res.lib)
		putStr(a, "telemetry.sdk.version", res.libVersion)
		putStr(a, "service.version", res.appVersion)
		putStr(a, "ouo.app.build", res.appBuild)
		putStr(a, "os.name", res.osName)
		putStr(a, "os.version", res.osVersion)
		putStr(a, "device.model.identifier", res.model)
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

var severityText = map[plog.SeverityNumber]string{
	plog.SeverityNumberInfo: "INFO", plog.SeverityNumberError: "ERROR", plog.SeverityNumberFatal: "FATAL",
}

func putStr(a pcommon.Map, k, v string) {
	if v != "" {
		a.PutStr(k, v)
	}
}

// truncate cuts s to n bytes without leaving half a character.
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}

// parseTime reads RFC 3339 or an epoch number in ms or s; zero when it is neither.
func parseTime(s string) time.Time {
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC()
	}
	f, err := strconv.ParseFloat(s, 64)
	switch {
	case err != nil || !(f > 0) || f > 1e14:
		return time.Time{}
	case f < 1e11:
		f *= 1000
	}
	return time.UnixMicro(int64(f * 1000)).UTC()
}
