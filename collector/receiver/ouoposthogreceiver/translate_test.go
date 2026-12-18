package ouoposthogreceiver

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
)

// testNow is after the kb fixtures (2026-11-10) and after testEpoch, the time
// the test translators count as their start.
var (
	testNow   = time.Date(2026, 11, 10, 3, 30, 0, 0, time.UTC)
	testEpoch = time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
)

const (
	sid    = "01a1c380-ee3a-7f3c-86a1-56e08bd74251" // the fixtures' session
	sidHex = "01a1c380ee3a7f3c86a156e08bd74251"
	wid    = "01a1c380-ee3a-7f3c-86a1-56e16de154a0"
)

var sidTime = uuidTime(sid)

func testProject() *project {
	return &project{ProjectConfig: ProjectConfig{OuoProjectID: "web-store", ServiceName: "store"}}
}

type testTranslator struct {
	*translator
	drops  map[string]int
	events map[string]int
}

func newTestTranslator(_ testing.TB) *testTranslator {
	tt := &testTranslator{drops: map[string]int{}, events: map[string]int{}}
	tt.translator = &translator{
		limit:    20 << 20,
		sessions: newSessions(StateConfig{MaxSessions: 100, TTL: 4 * time.Hour}, testEpoch),
		count:    func(_ *project, e string, ok bool) { tt.events[fmt.Sprint(e, " ", ok)]++ },
		drop:     func(_ *project, r string) { tt.drops[r]++ },
	}
	return tt
}

func (tt *testTranslator) body(c class, at time.Time, body string, m ...func(*job)) []plog.LogRecord {
	j := job{project: testProject(), class: c, token: testToken, body: []byte(body), query: url.Values{}, receivedAt: at}
	for _, f := range m {
		f(&j)
	}
	var out []plog.LogRecord
	for _, ld := range tt.translate(j) {
		out = append(out, allRecords(ld)...)
	}
	return out
}

func allRecords(ld plog.Logs) (out []plog.LogRecord) {
	for _, rl := range ld.ResourceLogs().All() {
		for _, sl := range rl.ScopeLogs().All() {
			for _, lr := range sl.LogRecords().All() {
				out = append(out, lr)
			}
		}
	}
	return out
}

// one translates a single event and returns its records without session.start.
func one(t *testing.T, event string, m ...func(*job)) []plog.LogRecord {
	t.Helper()
	recs := newTestTranslator(t).body(classEvents, testNow, `{"api_key":"phc_test","batch":[`+event+`]}`, m...)
	return slices.DeleteFunc(recs, func(lr plog.LogRecord) bool { return lr.EventName() == "session.start" })
}

func web(name, props string) string { return sdkEvent("web", name, props) }
func ios(name, props string) string { return sdkEvent("posthog-ios", name, props) }
func sdkEvent(lib, name, props string) string {
	if props != "" {
		props = "," + props
	}
	return fmt.Sprintf(`{"uuid":"%x","event":%q,"distinct_id":"d1","timestamp":"2026-11-10T03:29:35Z","properties":{"$lib":%q,"$session_id":%q,"$window_id":%q%s}}`,
		len(props)+len(name), name, lib, sid, wid, props)
}

// wantAttrs checks the given attributes; a nil value means absent.
func wantAttrs(t *testing.T, lr plog.LogRecord, want map[string]any) {
	t.Helper()
	got := lr.Attributes().AsRaw()
	for k, v := range want {
		if n, ok := v.(int); ok {
			v = int64(n)
		}
		if got[k] != v {
			t.Errorf("%s: %s = %#v, want %#v", lr.EventName(), k, got[k], v)
		}
	}
}

func single(t *testing.T, recs []plog.LogRecord, name string) plog.LogRecord {
	t.Helper()
	if len(recs) != 1 || recs[0].EventName() != name {
		var names []string
		for _, r := range recs {
			names = append(names, r.EventName())
		}
		t.Fatalf("records %v, want one %s", names, name)
	}
	return recs[0]
}

// fixture is a captured request of testdata/web-kb, its body put together again.
type fixture struct {
	TS       string          `json:"ts"`
	Path     string          `json:"path"`
	Body     json.RawMessage `json:"body"`
	Envelope struct {
		SentAt string `json:"sent_at"`
	} `json:"bodyEnvelope"`
}

func (f fixture) job(t testing.TB) job {
	t.Helper()
	at, err := time.Parse(time.RFC3339, f.TS)
	if err != nil {
		t.Fatal(err)
	}
	body := f.Body
	if f.Envelope.SentAt != "" {
		body, _ = json.Marshal(map[string]any{"api_key": "phc_<redacted>", "batch": f.Body, "sent_at": f.Envelope.SentAt})
	}
	// posthog-js sends every body gzipped, as text/plain.
	return job{project: testProject(), class: classify(f.Path), token: "phc_<redacted>", body: gz(t, string(body)), query: url.Values{}, receivedAt: at}
}

func loadFixture(t testing.TB, name string, v any) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "web-kb", name))
	if err == nil {
		err = json.Unmarshal(b, v)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func TestWebFixtures(t *testing.T) {
	tr := newTestTranslator(t)
	var got []string
	var all []plog.LogRecord
	run := func(f fixture) {
		for _, ld := range tr.translate(f.job(t)) {
			for _, rl := range ld.ResourceLogs().All() {
				want := map[string]any{
					"service.name": "store", "ouo.project.id": "web-store", "ouo.platform": "web", "ouo.rum.mode": "posthog",
					"telemetry.sdk.name": "web", "telemetry.sdk.version": "1.447.6",
				}
				if rl.ScopeLogs().At(0).Scope().Name() == scopeRUM {
					want["os.name"], want["os.version"] = "macOS", "10.15.7"
				}
				if res := rl.Resource().Attributes().AsRaw(); !maps.Equal(res, want) {
					// Events of one request can differ in $os only for $snapshot, which has none.
					t.Errorf("resource %v", res)
				}
			}
			for _, lr := range allRecords(ld) {
				got = append(got, lr.EventName())
				all = append(all, lr)
			}
		}
	}
	for _, name := range []string{"web-e-pageview.json", "web-i-v0-e-batch.json", "web-exceptions.json", "web-i-v1-logs-otlp.json", "web-s-snapshot-raw.json"} {
		var f fixture
		loadFixture(t, name, &f)
		run(f)
	}
	var beacons struct{ Events, Snapshots fixture }
	loadFixture(t, "web-unload-beacons.json", &beacons)
	run(beacons.Events)

	want := []string{
		"session.start", "browser.navigation",
		"browser.user_action.click", "ouo.user_action.frustration", "browser.web_vital", "browser.web_vital", "demo_manual_event",
		"exception", "exception", "exception", "exception",
	}
	if !slices.Equal(got[:len(want)], want) {
		t.Errorf("records\n got %v\nwant %v", got[:len(want)], want)
	}
	if n := strings.Count(strings.Join(got, " "), "session.start"); n != 1 {
		t.Errorf("%d session.start", n)
	}
	if !slices.Contains(got, "console") || !slices.Contains(got, "ouo.replay.chunk") {
		t.Errorf("no console or replay record in %v", got)
	}
	if len(tr.drops) != 0 {
		t.Errorf("drops %v", tr.drops)
	}
	for _, lr := range all {
		if v, _ := lr.Attributes().Get("session.id"); v.Str() != sidHex {
			t.Errorf("%s: session.id %q", lr.EventName(), v.Str())
		}
		if v, _ := lr.Attributes().Get("event.name"); v.Str() != lr.EventName() {
			t.Errorf("event.name %q on %s", v.Str(), lr.EventName())
		}
	}

	// posthog-js stamps the first $pageview some ms before it makes the session
	// id; a session does not start after its first event.
	wantAttrs(t, all[0], map[string]any{"ouo.session.started_at": all[1].Timestamp().AsTime().UnixMilli(), "session.previous_id": nil})
	if d := sidTime.Sub(all[0].Timestamp().AsTime()); d <= 0 || d > 50*time.Millisecond {
		t.Errorf("session.start %v before the id's time", d)
	}
	wantAttrs(t, all[1], map[string]any{
		"url.full": "http://posthog-capture.localhost:4570/", "browser.document.url.full": "http://posthog-capture.localhost:4570/",
		"browser.navigation.same_document": false, "ouo.view.id": "01a1c380ee0f7c5bb11ab6be8bcb324a", "ouo.posthog.window_id": wid,
		"ouo.posthog.distinct_id": "01a1c380-ee0a-7775-bca9-06f4379b3a53", "enduser.id": nil, "user.id": nil,
	})
	wantAttrs(t, all[2], map[string]any{
		"browser.tag_name": "button", "browser.css_selector": "button#btn-click", "ouo.viewport.width": 1280, "ouo.viewport.height": 813,
	})
	wantAttrs(t, all[3], map[string]any{
		"ouo.user_action.frustration.type": "rage", "browser.css_selector": "button#btn-rage",
	})
	wantAttrs(t, all[4], map[string]any{
		"browser.web_vital.name": "fcp", "browser.web_vital.value": 232.0, "browser.web_vital.delta": 232.0, "browser.web_vital.rating": "good",
		"browser.web_vital.id": "v6-1794281369173-2303181045963", "browser.web_vital.navigation_type": "navigate",
	})
	wantAttrs(t, all[6], map[string]any{"ouo.event.custom": true, "ouo.posthog.prop.token": nil})
	for i, want := range []struct {
		source, mechanism any
		handled           bool
	}{{nil, "onconsole", true}, {nil, "generic", false}, {nil, "generic", false}, {"manual", "generic", true}} {
		wantAttrs(t, all[7+i], map[string]any{
			"ouo.exception.source": want.source, "ouo.posthog.mechanism": want.mechanism, "ouo.exception.handled": want.handled,
			"ouo.exception.fatal": nil, "ouo.posthog.exception_level": "error",
		})
		if all[7+i].SeverityNumber() != plog.SeverityNumberError {
			t.Error("severity", all[7+i].SeverityNumber())
		}
	}
	// The crash site is the last frame on the wire and the first in the text.
	st, _ := all[7].Attributes().Get("exception.stacktrace")
	lines := strings.Split(st.Str(), "\n")
	if lines[0] != "Error: demo console error" || lines[len(lines)-1] != "  at $.onclick (http://posthog-capture.localhost:4570/:73:112) [in app]" {
		t.Errorf("stack:\n%s", st.Str())
	}
	for _, lr := range all {
		for k, v := range lr.Attributes().All() {
			if strings.Contains(v.AsString(), "Plain click") || strings.Contains(v.AsString(), "phc_") {
				t.Errorf("%s.%s leaks %q", lr.EventName(), k, v.AsString())
			}
		}
	}
}

func TestLogsFixture(t *testing.T) {
	var f fixture
	loadFixture(t, "web-i-v1-logs-otlp.json", &f)
	tr := newTestTranslator(t)
	lds := tr.translate(f.job(t))
	recs := allRecords(lds[0])
	lr := recs[1] // after session.start
	if lr.EventName() != "console" || lr.SeverityNumber() != plog.SeverityNumberInfo || lr.Body().Str() != `"demo log" {"a":1}` {
		t.Errorf("%s %v %q", lr.EventName(), lr.SeverityNumber(), lr.Body().Str())
	}
	if want := time.UnixMilli(1794281375179).UTC(); !lr.Timestamp().AsTime().Equal(want) {
		t.Errorf("time %v", lr.Timestamp().AsTime())
	}
	wantAttrs(t, lr, map[string]any{"message": `"demo log" {"a":1}`, "ouo.posthog.window_id": wid, "browser.document.url.full": "http://posthog-capture.localhost:4570/"})
	if recs[2].SeverityNumber() != plog.SeverityNumberWarn || recs[2].SeverityText() != "WARN" {
		t.Error("severity changed")
	}
	if v, ok := lr.Attributes().Get("ouo.posthog.prop.host"); ok {
		t.Errorf("an SDK attribute was copied: %v", v.Str())
	}
}

func TestMobileLogs(t *testing.T) {
	body := `{"resourceLogs":[{"resource":{"attributes":[{"key":"telemetry.sdk.name","value":{"stringValue":"posthog-ios"}},{"key":"service.version","value":{"stringValue":"2.1"}}]},
		"scopeLogs":[{"logRecords":[{"timeUnixNano":"1794281375000000000","severityNumber":17,"severityText":"error","traceId":"0102030405060708090a0b0c0d0e0f10","spanId":"0102030405060708","body":{"stringValue":"boom"},
		"attributes":[{"key":"sessionId","value":{"stringValue":"` + sid + `"}},{"key":"screen.name","value":{"stringValue":"Cart"}},{"key":"order","value":{"intValue":"7"}},{"key":"tags","value":{"arrayValue":{}}}]}]}]}]}`
	tr := newTestTranslator(t)
	lr := tr.body(classLogs, testNow, body)[1]
	if lr.EventName() != "log" || lr.TraceID().String() != "0102030405060708090a0b0c0d0e0f10" || lr.SpanID().String() != "0102030405060708" {
		t.Error(lr.EventName(), lr.TraceID(), lr.SpanID())
	}
	wantAttrs(t, lr, map[string]any{"message": "boom", "app.screen.name": "Cart", "ouo.posthog.prop.order": 7, "ouo.posthog.prop.tags": nil, "session.id": sidHex})
	tr.body(classLogs, testNow, `{"resourceLogs":7}`)
	tr.body(classLogs, testNow, `{"resourceLogs":[{"scopeLogs":[{"logRecords":[{}]}]}]}`)
	if tr.drops["malformed"] != 1 || tr.drops["lib"] != 1 {
		t.Errorf("drops %v", tr.drops)
	}
}

func TestNavigation(t *testing.T) {
	tr := newTestTranslator(t)
	url := `"$current_url":"https://u:p@shop.example/a?q=secret&b#frag"`
	recs := tr.body(classEvents, testNow, `[`+web("$pageview", url)+`,`+web("$pageview", url+`,"$prev_pageview_pathname":"/a"`)+`,`+web("$pageleave", `"$prev_pageview_duration":3`)+`]`)
	if len(recs) != 3 {
		t.Fatalf("%d records", len(recs))
	}
	clean := "https://REDACTED:REDACTED@shop.example/a?q=REDACTED&b"
	wantAttrs(t, recs[1], map[string]any{"url.full": clean, "browser.document.url.full": clean, "browser.navigation.same_document": false})
	wantAttrs(t, recs[2], map[string]any{"browser.navigation.same_document": true})
	if recs[1].Body().AsString() != "" {
		t.Error("the browser SDK writes no body")
	}
	if tr.events["$pageleave false"] != 1 || tr.events["$pageview true"] != 2 {
		t.Errorf("events %v", tr.events)
	}

	recs = newTestTranslator(t).body(classEvents, testNow, `[`+ios("$screen", `"$screen_name":"Home"`)+`,`+ios("$screen", `"$screen_name":"Checkout"`)+`]`)
	wantAttrs(t, recs[1], map[string]any{"url.path": "/Home", "ouo.navigation.kind": "screen", "ouo.navigation.from": nil})
	wantAttrs(t, recs[2], map[string]any{"url.path": "/Checkout", "ouo.navigation.from": "/Home"})
	if recs[2].Body().Str() != "navigation" {
		t.Errorf("body %q", recs[2].Body().Str())
	}
}

func TestWebInteractions(t *testing.T) {
	chain := `"$elements_chain":"svg.icon:nth-child=\"1\"nth-of-type=\"1\";span.hover:flex:nth-of-type=\"2\"text=\"John; \\\"Doe\\\"\";a.btn:attr__href=\"/u/7\"nth-of-type=\"3\";div:attr_id=\"user-1234567\"nth-of-type=\"1\";section:attr_id=\"main\";body"`
	click := single(t, one(t, web("$autocapture", `"$event_type":"click","$el_text":"John",`+chain)), "browser.user_action.click")
	wantAttrs(t, click, map[string]any{"browser.tag_name": "a", "browser.css_selector": "section#main > div > a:nth-of-type(3)", "ouo.event.custom": nil})
	for k, v := range click.Attributes().All() {
		if strings.Contains(v.AsString(), "John") || strings.Contains(v.AsString(), "/u/7") || strings.Contains(v.AsString(), "1234567") {
			t.Errorf("%s leaks %q", k, v.AsString())
		}
	}
	change := single(t, one(t, web("$autocapture", `"$event_type":"change",`+chain)), "posthog.autocapture.change")
	wantAttrs(t, change, map[string]any{"ouo.event.custom": true, "browser.tag_name": "a"})
	dead := single(t, one(t, web("$dead_click", chain)), "ouo.user_action.frustration")
	wantAttrs(t, dead, map[string]any{"ouo.user_action.frustration.type": "dead", "browser.tag_name": "a"})
	old := single(t, one(t, web("$autocapture", `"$event_type":"click","$elements":[{"tag_name":"button","attr__id":"buy","nth_of_type":2,"$el_text":"John"},{"tag_name":"body"}]`)), "browser.user_action.click")
	wantAttrs(t, old, map[string]any{"browser.css_selector": "button#buy"})
}

func TestMobileInteractions(t *testing.T) {
	chain := `"$elements_chain":"UILabel:text=\"Pay John\";UIButton:attr__class=\"UIControl\"attr_id=\"pay\"attr__aria-label=\"Pay John\";UIView"`
	tap := single(t, one(t, ios("$autocapture", `"$event_type":"touch","$screen_name":"Cart","$touch_x":10.5,`+chain)), "ui.tap")
	wantAttrs(t, tap, map[string]any{
		"ouo.ui.target": "pay", "ouo.ui.view_type": "UILabel", "ouo.ui.gesture": "tap", "app.screen.name": "Cart", "ouo.ui.path": "UIView > UIButton > UILabel",
	})
	if tap.Body().Str() != "Tap pay (UILabel) on Cart" {
		t.Errorf("body %q", tap.Body().Str())
	}
	swipe := single(t, one(t, ios("$autocapture", `"$event_type":"swipe","$elements_chain":"UIView"`)), "ui.tap")
	if swipe.Body().Str() != "Swipe UIView" {
		t.Errorf("body %q", swipe.Body().Str())
	}
	toggle := single(t, one(t, ios("$autocapture", `"$event_type":"toggle",`+chain)), "posthog.autocapture.toggle")
	wantAttrs(t, toggle, map[string]any{"ouo.event.custom": true, "ouo.ui.target": "pay"})
	rn := single(t, one(t, sdkEvent("posthog-react-native", "$autocapture", `"$event_type":"touch","$elements":[{"tag_name":"RCTText","$el_text":"Pay John"},{"tag_name":"Button","attr__testID":"pay"}]`)), "ui.tap")
	wantAttrs(t, rn, map[string]any{"ouo.ui.target": "pay", "ouo.ui.view_type": "RCTText"})
	// The chain as posthog-android's InteractionTarget.kt writes it.
	const droidProps = `"$event_type":"touch","$touch_x":10.5,"$touch_y":20,"$ce_version":1,"$elements_chain":"materialbutton:attr__id=\"pay_button\"attr_id=\"pay_button\"nth-child=\"2\"nth-of-type=\"1\";linearlayout:nth-child=\"1\"nth-of-type=\"1\""`
	droid := single(t, one(t, sdkEvent("posthog-android", "$autocapture", droidProps)), "ui.tap")
	wantAttrs(t, droid, map[string]any{"ouo.ui.target": "pay_button", "ouo.ui.view_type": "materialbutton", "ouo.ui.path": "linearlayout > materialbutton", "ouo.ui.gesture": "tap"})
	dead := single(t, one(t, sdkEvent("posthog-android", "$dead_click", droidProps)), "ouo.user_action.frustration")
	wantAttrs(t, dead, map[string]any{"ouo.user_action.frustration.type": "dead", "ouo.ui.target": "pay_button"})
	rage := single(t, one(t, ios("$rageclick", chain)), "ouo.user_action.frustration")
	wantAttrs(t, rage, map[string]any{"ouo.user_action.frustration.type": "rage", "ouo.ui.target": "pay"})
}

func TestWebVitals(t *testing.T) {
	recs := one(t, web("$web_vitals", `"$web_vitals_INP_value":180.5,"$web_vitals_INP_event":{"id":"v","rating":"good","delta":20,"timestamp":1794281370000,"attribution":{"interactionTarget":"html>body>div#app.x>button.btn","interactionType":"pointer","inputDelay":1,"processingDuration":2.5,"presentationDelay":3}},"$web_vitals_CLS_value":0,"$web_vitals_TTFB_value":9`))
	if len(recs) != 2 {
		t.Fatalf("%d records", len(recs))
	}
	wantAttrs(t, recs[0], map[string]any{"browser.web_vital.name": "cls", "browser.web_vital.value": 0.0})
	wantAttrs(t, recs[1], map[string]any{
		"browser.web_vital.name": "inp", "browser.web_vital.value": 180.5, "browser.web_vital.delta": 180.5,
		"browser.web_vital.attribution.interaction_target": "html > body > div#app > button", "browser.web_vital.attribution.interaction_type": "pointer",
		"browser.web_vital.attribution.input_delay": 1.0, "browser.web_vital.attribution.processing_duration": 2.5, "browser.web_vital.attribution.presentation_delay": 3.0,
	})
	if got := recs[1].Timestamp().AsTime().UnixMilli(); got != 1794281370000 {
		t.Errorf("time %d", got)
	}
}

func TestLifecycle(t *testing.T) {
	tr := newTestTranslator(t)
	recs := tr.body(classEvents, testNow, `[`+strings.Join([]string{
		ios("Application Installed", `"version":"1"`), ios("Application Opened", `"a":1`), ios("Application Became Active", `"b":1`),
		ios("Application Backgrounded", `"c":1`), ios("Application Opened", `"from_background":true`),
	}, ",")+`]`)
	var got []string
	for _, r := range recs[1:] {
		v, _ := r.Attributes().Get("ouo.app.state")
		got = append(got, r.EventName()+":"+v.Str()+":"+r.Body().Str())
	}
	want := []string{"Application Installed::Application Installed", "app.lifecycle:foreground:app foreground", "app.lifecycle:background:app background", "app.lifecycle:foreground:app foreground"}
	if !slices.Equal(got, want) {
		t.Errorf("got %q", got)
	}
}

func TestCustomEvents(t *testing.T) {
	var many strings.Builder
	for i := range 40 {
		fmt.Fprintf(&many, `,"k%02d":%d`, i, i)
	}
	lr := single(t, one(t, web("order paid", `"$ip":"1.2.3.4","token":"phc_test","distinct_id":"d1","a":"`+strings.Repeat("é", 600)+`","b":1.5,"c":true,"d":null,"e":{"x":1},"f":[1]`+many.String())), "order paid")
	n := 0
	for k := range lr.Attributes().All() {
		if strings.HasPrefix(k, propPrefix) {
			n++
		}
	}
	if n != 32 {
		t.Errorf("%d properties", n)
	}
	wantAttrs(t, lr, map[string]any{
		"ouo.event.custom": true, propPrefix + "a": strings.Repeat("é", 512), propPrefix + "b": 1.5, propPrefix + "c": true, propPrefix + "d": nil,
		propPrefix + "e": nil, propPrefix + "k00": 0, propPrefix + "k28": 28, propPrefix + "k29": nil, propPrefix + "$ip": nil, propPrefix + "token": nil,
	})
	off := false
	lr = single(t, one(t, web("order", `"a":1`), func(j *job) { j.project.CopyProperties = &off }), "order")
	wantAttrs(t, lr, map[string]any{propPrefix + "a": nil})
	for name, want := range map[string]string{"exception": "posthog.exception", "session.end": "posthog.session.end", "navigation": "posthog.navigation", "ouo.x": "posthog.ouo.x", "sessions": "sessions"} {
		single(t, one(t, web(name, "")), want)
	}
}

func TestNotTranslated(t *testing.T) {
	tr := newTestTranslator(t)
	for _, name := range []string{"$identify", "$set", "$feature_flag_called", "$$heatmap", "$ai_generation", "$made_up", "survey shown"} {
		recs := tr.body(classEvents, testNow, `[`+web(name, "")+`]`)
		if translated := len(recs) > 0; translated != (name == "survey shown") {
			t.Errorf("%s: %d records", name, len(recs))
		}
	}
	for _, body := range []string{
		`[` + sdkEvent("posthog-python", "a", "") + `]`, `[{"event":"a","properties":{}}]`,
	} {
		if recs := tr.body(classEvents, testNow, body); len(recs) != 0 {
			t.Errorf("%s translated", body)
		}
	}
	if tr.events["other false"] != 2 || tr.events["custom false"] != 2 || tr.events["$identify false"] != 1 || tr.drops["lib"] != 2 {
		t.Errorf("events %v drops %v", tr.events, tr.drops)
	}
}

func TestMobileCrash(t *testing.T) {
	const crash = `"$exception_level":"fatal","$exception_source":"ios.crash_reporter","$app_version":"2.1","$app_build":"44","$device_model":"iPhone17,1","$os_name":"iOS","$os_version":"26.1","$is_identified":true,
		"$debug_images":[{"type":"macho","code_file":"/private/App.app/App","debug_id":"AB","image_addr":"0x0000000100000000","image_size":4096,"arch":"arm64"},{"type":"macho","code_file":"/usr/lib/unused","debug_id":"CD","image_addr":"0x9"}],
		"$exception_list":[{"type":"SIGTRAP","value":"trap","mechanism":{"type":"signal","handled":false},"stacktrace":{"frames":[
			{"instruction_addr":"0x0000000100000010","image_addr":"0x0000000100000000","package":"App","module":"App","in_app":true},
			{"function":"pay()","module":"App","package":"App","filename":"Pay.swift","lineno":12,"in_app":true}]}}]`
	tr := newTestTranslator(t)
	j := job{project: testProject(), class: classEvents, token: testToken, query: url.Values{}, receivedAt: testNow,
		body: []byte(`[` + ios("$screen", `"$screen_name":"Pay","$app_version":"2.1","$app_build":"44","$device_model":"iPhone17,1","$os_name":"iOS","$os_version":"26.1"`) + `,` + ios("$exception", crash) + `]`)}
	lds := tr.translate(j)
	if n := lds[0].ResourceLogs().Len(); n != 1 {
		t.Errorf("%d resources", n)
	}
	res := lds[0].ResourceLogs().At(0).Resource().Attributes().AsRaw()
	for k, v := range map[string]any{"ouo.platform": "mobile", "service.version": "2.1", "ouo.app.build": "44", "device.model.identifier": "iPhone17,1", "os.name": "iOS", "os.version": "26.1", "telemetry.sdk.name": "posthog-ios"} {
		if res[k] != v {
			t.Errorf("resource %s = %v", k, res[k])
		}
	}
	recs := allRecords(lds[0])
	if len(recs) != 4 {
		t.Fatalf("%d records", len(recs))
	}
	if recs[2].SeverityNumber() != plog.SeverityNumberFatal || recs[2].Body().Str() != "SIGTRAP: trap" {
		t.Error(recs[2].SeverityNumber(), recs[2].Body().Str())
	}
	wantAttrs(t, recs[2], map[string]any{
		"exception.type": "SIGTRAP", "exception.message": "trap", "ouo.exception.fatal": true, "ouo.exception.handled": false, "ouo.exception.kind": "native",
		"ouo.posthog.exception_source": "ios.crash_reporter", "app.screen.name": "Pay", "user.id": "d1", "enduser.id": nil,
		"exception.stacktrace":     "SIGTRAP: trap\n  at pay() (Pay.swift:12) [in app]\n  at ? (App 0x0000000100000010 0x100000000 + 16) [in app]",
		"ouo.posthog.debug_images": `[{"type":"macho","code_file":"App","debug_id":"AB","image_addr":"0x0000000100000000","image_size":4096,"arch":"arm64"}]`,
	})
	at := time.Date(2026, 11, 10, 3, 29, 35, 0, time.UTC)
	wantAttrs(t, recs[3], map[string]any{
		"event.name": "session.end", "ouo.session.end_reason": "crash", "ouo.session.started_at": sidTime.UnixMilli(),
		"ouo.session.ended_at": at.UnixMilli(), "ouo.session.duration_ms": at.Sub(sidTime).Milliseconds(),
	})
	// A second fatal event does not end the session again.
	if recs := tr.body(classEvents, testNow, `[`+ios("$exception", crash+`,"z":1`)+`]`); len(recs) != 1 {
		t.Errorf("%d records after the crash", len(recs))
	}
}

func TestExceptionDetails(t *testing.T) {
	chain := `"$exception_list":[{"type":"Outer","value":"a","mechanism":{"type":"generic","handled":true},"stacktrace":{"frames":[{"function":"old","filename":"https://x.example/a.js?k=secret#f","lineno":1,"colno":2},{"function":"new","filename":"b.js","lineno":3}]}},{"type":"Cause","value":"b"}]`
	lr := single(t, one(t, web("$exception", chain)), "exception")
	wantAttrs(t, lr, map[string]any{
		"exception.type":       "Outer",
		"exception.stacktrace": "Outer: a\n  at new (b.js:3)\n  at old (https://x.example/a.js?k=REDACTED:1:2)\nCaused by: Cause: b",
	})
	lr = single(t, one(t, web("$exception", `"$exception_type":"TypeError","$exception_message":"old SDK"`)), "exception")
	wantAttrs(t, lr, map[string]any{"exception.type": "TypeError", "exception.message": "old SDK"})

	frame := `{"function":"` + strings.Repeat("f", 1000) + `"}`
	big := `"$exception_list":[{"type":"E","stacktrace":{"frames":[` + strings.Repeat(frame+",", 99) + frame + `]}}]`
	lr = single(t, one(t, web("$exception", big)), "exception")
	if st, _ := lr.Attributes().Get("exception.stacktrace"); len(st.Str()) > maxStackBytes || len(st.Str()) < maxStackBytes-2000 {
		t.Errorf("stack of %d bytes", len(st.Str()))
	}
	for _, tc := range []struct {
		mechanism string
		handled   bool
		kind      string
	}{{"generic", true, "captured"}, {"generic", false, "uncaught"}, {"onunhandledrejection", false, "unhandledrejection"}, {"nsexception", false, "native"}, {"onconsole", true, "console"}} {
		lr = single(t, one(t, ios("$exception", fmt.Sprintf(`"$exception_level":"error","$exception_list":[{"type":"E","mechanism":{"type":%q,"handled":%v}}]`, tc.mechanism, tc.handled))), "exception")
		wantAttrs(t, lr, map[string]any{"ouo.exception.kind": tc.kind, "ouo.exception.fatal": false})
	}
}

func TestTime(t *testing.T) {
	ev := func(fields string) string {
		return `{"event":"a",` + fields + `"properties":{"$lib":"web"}}`
	}
	ts := `"timestamp":"2026-11-10T01:00:00Z",`
	for name, tc := range map[string]struct {
		body string
		mod  func(*job)
		want string
	}{
		"as sent":             {`[` + ev(ts) + `]`, nil, "2026-11-10T01:00:00Z"},
		"sent_at in the body": {`{"api_key":"phc_test","sent_at":"2026-11-10T01:00:10Z","batch":[` + ev(ts) + `]}`, nil, "2026-11-10T03:29:50Z"},
		"sent_at per event":   {`[` + ev(ts+`"sent_at":"2026-11-10T01:00:20Z",`) + `]`, nil, "2026-11-10T03:29:40Z"},
		"sent by the request": {`[` + ev(ts) + `]`, func(j *job) { j.sentAt = time.Date(2026, 11, 10, 1, 0, 30, 0, time.UTC) }, "2026-11-10T03:29:30Z"},
		"no skew correction":  {`{"api_key":"phc_test","sent_at":"2026-11-10T01:00:10Z","batch":[` + ev(ts+`"options":{"disable_skew_correction":true},`) + `]}`, nil, "2026-11-10T01:00:00Z"},
		"epoch ms":            {`[` + ev(`"timestamp":1794279600000,`) + `]`, nil, "2026-11-10T03:00:00Z"},
		"offset":              {`[` + ev(`"offset":5000,`) + `]`, nil, "2026-11-10T03:29:55Z"},
		"nothing":             {`[` + ev(``) + `]`, nil, "2026-11-10T03:30:00Z"},
		"far in the future":   {`[` + ev(`"timestamp":"2026-11-12T00:00:00Z",`) + `]`, nil, "2026-11-10T03:30:00Z"},
	} {
		t.Run(name, func(t *testing.T) {
			if tc.mod == nil {
				tc.mod = func(*job) {}
			}
			lr := single(t, newTestTranslator(t).body(classEvents, testNow, tc.body, tc.mod), "a")
			if got := lr.Timestamp().AsTime().Format(time.RFC3339); got != tc.want {
				t.Errorf("%s, want %s", got, tc.want)
			}
			wantAttrs(t, lr, map[string]any{"session.id": nil, "ouo.posthog.session_match": "none"})
		})
	}
}

func TestMalformed(t *testing.T) {
	tr := newTestTranslator(t)
	for _, body := range []string{`nope`, `{"batch":3}`, `[1]`, `[{"api_key":"phc_test","event":"a"},{"api_key":"phc_other","event":"b"}]`} {
		before := tr.drops["malformed"]
		if recs := tr.body(classEvents, testNow, body); len(recs) != 0 || tr.drops["malformed"] != before+1 {
			t.Errorf("%s: %d records, drops %v", body, len(recs), tr.drops)
		}
	}
	// One odd event, or an odd field, does not cost the others.
	recs := tr.body(classEvents, testNow, `[7,{"event":"a","uuid":{"x":1},"timestamp":[1],"properties":{"$lib":"web","$session_id":5}}]`)
	if len(recs) != 2 {
		t.Errorf("%d records", len(recs))
	}
}

func TestResentEventsAreSkipped(t *testing.T) {
	var f struct {
		Attempts []struct {
			TS     string   `json:"ts"`
			Status int      `json:"status"`
			UUIDs  []string `json:"uuids"`
			SentAt string   `json:"sent_at"`
		} `json:"attempts"`
	}
	loadFixture(t, "web-retry-500.json", &f)
	tr := newTestTranslator(t)
	n := 0
	for _, a := range f.Attempts { // as if PostHog had taken each one but the answer was lost
		at, _ := time.Parse(time.RFC3339, a.TS)
		body := fmt.Sprintf(`{"api_key":"phc_test","sent_at":%q,"batch":[{"uuid":%q,"event":"$pageview","properties":{"$lib":"web","$session_id":%q}}]}`, a.SentAt, a.UUIDs[0], sid)
		for _, lr := range tr.body(classEvents, at, body) {
			if lr.EventName() == "browser.navigation" {
				n++
			}
		}
	}
	if n != 1 || tr.drops["duplicate"] != 2 {
		t.Errorf("%d navigations, drops %v", n, tr.drops)
	}
	// Events without a session are recognised too, and the memory is a ring.
	ev := func(i int) string {
		return fmt.Sprintf(`[{"uuid":"u%d","event":"a","distinct_id":"d","properties":{"$lib":"web"}}]`, i)
	}
	for i := range maxSeenEvents + 1 {
		tr.body(classEvents, testNow, ev(i))
	}
	if len(tr.body(classEvents, testNow, ev(maxSeenEvents))) != 0 || len(tr.body(classEvents, testNow, ev(0))) != 1 {
		t.Error("the ring should know the latest uuid and have forgotten the first")
	}
}

func TestSessions(t *testing.T) {
	tr := newTestTranslator(t)
	ev := func(id, distinct, ts string) string {
		return fmt.Sprintf(`[{"event":"a","distinct_id":%q,"timestamp":%q,"properties":{"$lib":"web","$session_id":%q}}]`, distinct, ts, id)
	}
	const later = "01a1c390-0000-7000-8000-000000000001"
	first := tr.body(classEvents, testNow, ev(sid, "d1", "2026-11-10T03:29:35Z"))
	second := tr.body(classEvents, testNow.Add(time.Hour), ev(later, "d1", "2026-11-10T04:20:00Z"))
	other := tr.body(classEvents, testNow.Add(time.Hour), ev("01a1c390-0000-7000-8000-000000000002", "d2", "2026-11-10T04:20:00Z"))
	wantAttrs(t, first[0], map[string]any{"session.previous_id": nil})
	wantAttrs(t, second[0], map[string]any{"session.previous_id": sidHex, "ouo.session.started_at": uuidTime(later).UnixMilli()})
	wantAttrs(t, other[0], map[string]any{"session.previous_id": nil})
	if n := len(tr.body(classEvents, testNow.Add(time.Hour), ev(sid, "d1", "2026-11-10T03:31:00Z"))); n != 1 {
		t.Errorf("a known session started again (%d records)", n)
	}

	// Ids that carry no usable time: the event's time, and a hash when not a UUID.
	for _, id := range []string{"my-session", "00000000-0000-4000-8000-000000000000", "01a0c380-ee3a-7f3c-86a1-56e08bd74251"} {
		recs := tr.body(classEvents, testNow, ev(id, "d3", "2026-11-10T03:29:35Z"))
		if !recs[0].Timestamp().AsTime().Equal(recs[1].Timestamp().AsTime()) {
			t.Errorf("%s started at %v", id, recs[0].Timestamp().AsTime())
		}
		if v, _ := recs[0].Attributes().Get("session.id"); !hex32Re.MatchString(v.Str()) {
			t.Errorf("session.id %q", v.Str())
		}
	}
}

var hex32Re = regexp.MustCompile(`^[0-9a-f]{32}$`)

// After a restart a session starts again with the same timestamp, although the
// network time of the two requests differs.
func TestRestartRepeatsTheSameStart(t *testing.T) {
	var starts []pcommon.Timestamp
	for _, latency := range []time.Duration{20 * time.Millisecond, 900 * time.Millisecond} {
		sent := time.Date(2026, 11, 10, 3, 29, 36, 0, time.UTC)
		recs := newTestTranslator(t).body(classEvents, sent.Add(latency), `{"api_key":"phc_test","sent_at":"2026-11-10T03:29:36Z","batch":[`+web("a", "")+`]}`)
		starts = append(starts, recs[0].Timestamp())
	}
	if starts[0] != starts[1] {
		t.Errorf("starts %v", starts)
	}
}

func TestClockSkewMovesTheStart(t *testing.T) {
	// The device is two hours behind.
	recs := newTestTranslator(t).body(classEvents, testNow.Add(2*time.Hour), `{"api_key":"phc_test","sent_at":"2026-11-10T03:30:00Z","batch":[`+web("a", "")+`]}`)
	if got := recs[0].Timestamp().AsTime(); !got.Equal(sidTime.Add(2 * time.Hour)) {
		t.Errorf("start %v", got)
	}
}

func TestStateIsBounded(t *testing.T) {
	s := newSessions(StateConfig{MaxSessions: 2, TTL: time.Hour}, testEpoch)
	a := s.get("p", sid, "d", testNow, 0)
	s.start(a, testNow)
	s.get("p", "b", "d", testNow, 0)
	s.get("p", "c", "d", testNow, 0)
	if s.lru.Len() != 2 || len(s.byKey) != 2 || len(s.latest) != 0 || !s.knownSince.Equal(sidTime) {
		t.Errorf("%d sessions, %d latest, known since %v", s.lru.Len(), len(s.latest), s.knownSince)
	}
	s.get("p", "e", "d", testNow.Add(2*time.Hour), 0)
	if s.lru.Len() != 1 {
		t.Errorf("%d sessions after the TTL", s.lru.Len())
	}
	for i := range maxWindows + 5 {
		a.window(fmt.Sprint(i))
	}
	if len(a.windows) != maxWindows {
		t.Errorf("%d windows", len(a.windows))
	}
}

func BenchmarkTranslate(b *testing.B) {
	for _, name := range []string{"web-i-v0-e-batch.json", "web-s-snapshot-raw.json"} {
		b.Run(name, func(b *testing.B) {
			var f fixture
			loadFixture(b, name, &f)
			j := f.job(b)
			b.SetBytes(int64(len(j.body)))
			b.ReportAllocs()
			for b.Loop() {
				newTestTranslator(b).translate(j)
			}
		})
	}
}

// posthog-ios stamps a crash in whole seconds: one in the session's first
// second lies before its start and must still end the session.
func TestCrashInTheFirstSecond(t *testing.T) {
	ev := strings.Replace(ios("$exception", `"$exception_level":"fatal","$exception_list":[{"type":"SIGTRAP"}]`),
		`"timestamp":"`, `"timestamp":"`+sidTime.Truncate(time.Second).Format(time.RFC3339)+`","was":"`, 1)
	recs := newTestTranslator(t).body(classEvents, testNow, `{"api_key":"phc_test","batch":[`+
		ios("$screen", `"$screen_name":"Home"`)+`,`+ev+`]}`)
	wantAttrs(t, recs[len(recs)-1], map[string]any{"event.name": "session.end", "ouo.session.end_reason": "crash", "ouo.session.duration_ms": 0, "ouo.session.ended_at": sidTime.UnixMilli()})
}

// Attribute names of Alpine.js and Vue, and values the SDKs escape badly, must
// not bring attribute values or typed text into a tag.
func TestElementsChainKeepsTextOut(t *testing.T) {
	for chain, want := range map[string][]element{
		`button:attr__@click.prevent="pay('John')"attr__x-on:click="y"nth-of-type="2"text="John";div.hover:flex:attr__:class="{a:1}"attr_id="main"`: {{tag: "button", nth: 2}, {tag: "div", id: "main"}},
		`UITextField:text="C:\"attr__label="a;secret";UIView`: {{tag: "UITextField"}},
		`a:href="/x;y"text="b;c";body`:                        {{tag: "a"}, {tag: "body"}},
	} {
		if got := parseChain(chain); !slices.Equal(got, want) {
			t.Errorf("%s\n got %+v\nwant %+v", chain, got, want)
		}
	}
}
