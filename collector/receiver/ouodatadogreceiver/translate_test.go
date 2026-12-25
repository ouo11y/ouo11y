package ouodatadogreceiver

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"net/http"
	"path"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/ptrace"
)

func testProject() *project {
	return &project{ProjectConfig: ProjectConfig{OuoProjectID: "web-store"}}
}

type testTranslator struct {
	*translator
	drops  map[string]int
	events map[string]int
}

func newTestTranslator() *testTranslator {
	tt := &testTranslator{drops: map[string]int{}, events: map[string]int{}}
	cfg := createDefaultConfig().(*Config)
	cfg.State = StateConfig{MaxSessions: 100, TTL: 4 * time.Hour, ViewIdle: 10 * time.Minute}
	tt.translator = newTranslator(cfg,
		func(_ *project, e string, ok bool) { tt.events[fmt.Sprint(e, " ", ok)]++ },
		func(_ *project, r string) { tt.drops[r]++ })
	return tt
}

// testNow is the receipt of every request; events happen a minute before it.
var testNow = time.UnixMilli(1798052760000).UTC()

const (
	sid    = "69c97c84-03af-4736-9920-d85a31fb8124"
	sidHex = "69c97c8403af47369920d85a31fb8124"
	vid    = "9a210b13-ec9a-437b-80f0-27ea4e685fdd"
	at     = 1798052700000
)

func (tt *testTranslator) send(track, body string, m ...func(*job)) records {
	j := job{project: testProject(), target: target{track: track}, body: []byte(body), receivedAt: testNow}
	for _, f := range m {
		f(&j)
	}
	var r records
	r.add(tt.translate(j))
	return r
}

// event builds a RUM event of a source; more is JSON members, date and _dd included when needed.
func event(source, typ, more string) string {
	name := `"url":"https://shop.example/cart?coupon=X#pay"`
	if source != "browser" {
		name = `"name":"Cart","url":"com/shop/Cart"`
	}
	return fmt.Sprintf(`{"type":%q,"date":%d,"source":%q,"service":"store","session":{"id":%q},"view":{"id":%q,%s},%s}`, typ, at, source, sid, vid, name, more)
}

// viewEvent builds a view event; view and more are JSON members.
func viewEvent(source string, version int, view, more string) string {
	name := `"url":"https://shop.example/"`
	if source != "browser" {
		name = `"name":"Cart"`
	}
	return fmt.Sprintf(`{"type":"view","date":%d,"source":%q,"service":"store","session":{"id":%q},"view":{"id":%q,%s%s},"_dd":{"document_version":%d}%s}`,
		at, source, sid, vid, name, view, version, more)
}

func (r records) names() string {
	var out []string
	for _, lr := range r.logs {
		out = append(out, lr.EventName())
	}
	return strings.Join(out, ",")
}

func (r records) one(t *testing.T, name string) plog.LogRecord {
	t.Helper()
	var found []plog.LogRecord
	for _, lr := range r.logs {
		if lr.EventName() == name {
			found = append(found, lr)
		}
	}
	if len(found) != 1 {
		t.Fatalf("records %s, want one %s", r.names(), name)
	}
	return found[0]
}

// wantAttrs checks the given attributes; a nil value means absent.
func wantAttrs(t *testing.T, m pcommon.Map, want map[string]any) {
	t.Helper()
	got := m.AsRaw()
	for k, v := range want {
		if n, ok := v.(int); ok {
			v = int64(n)
		}
		if got[k] != v {
			t.Errorf("%s = %#v, want %#v", k, got[k], v)
		}
	}
}

func gz(t testing.TB, s string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	_, _ = w.Write([]byte(s))
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestMobileActions(t *testing.T) {
	for name, tc := range map[string]struct {
		source, action string
		want           string
		attrs          map[string]any
	}{
		"tap":                                  {"ios", `{"id":"a","type":"tap","target":{"name":"UIButton(pay)"}}`, "ui.tap", map[string]any{"ouo.ui.target": "UIButton(pay)", "ouo.ui.gesture": "tap", "app.screen.name": "Cart", "session.id": sidHex}},
		"flutter":                              {"flutter", `{"id":"a","type":"tap","target":{"name":"ElevatedButton(Pay 25 EUR)"}}`, "ui.tap", map[string]any{"ouo.ui.target": "ElevatedButton"}},
		"scroll":                               {"android", `{"id":"a","type":"scroll","target":{"name":"list"}}`, "ui.tap", map[string]any{"ouo.ui.gesture": "scroll"}},
		"android id":                           {"android", `{"id":"a","type":"tap","target":{"name":""}},"action.target.classname":"android.widget.Button","action.target.resource_id":"pay"`, "ui.tap", map[string]any{"ouo.ui.target": "pay"}},
		"android without an id":                {"android", `{"id":"a","type":"tap","target":{"name":""}},"action.target.classname":"android.widget.Button","action.target.resource_id":"0x-1"`, "ui.tap", map[string]any{"ouo.ui.target": "android.widget.Button"}},
		"android named by the app":             {"android", `{"id":"a","type":"tap","target":{"name":"Pay"}},"action.target.resource_id":"pay"`, "ui.tap", map[string]any{"ouo.ui.target": "Pay"}},
		"back":                                 {"android", `{"id":"a","type":"back"}`, "datadog.action.back", map[string]any{"ouo.event.custom": true}},
		"custom":                               {"ios", `{"id":"a","type":"custom","target":{"name":"order_placed"}}`, "order_placed", map[string]any{"ouo.datadog.context.total": 25, "ouo.datadog.context.nested": nil, "ouo.datadog.event_id": "a"}},
		"an app event named like one of ouo's": {"ios", `{"id":"a","type":"custom","target":{"name":"exception"}}`, "datadog.exception", nil},
		"start":                                {"ios", `{"id":"a","type":"application_start","loading_time":420000000}`, "ouo.app.start", map[string]any{"ouo.app.start.duration_ms": 420.0, "ouo.app.start.type": "cold"}},
	} {
		t.Run(name, func(t *testing.T) {
			got := newTestTranslator().send("rum", event(tc.source, "action", `"action":`+tc.action+`,"context":{"total":25,"nested":{"a":1}}`))
			if len(got.logs) != 1 {
				t.Fatal(got.names())
			}
			wantAttrs(t, got.one(t, tc.want).Attributes(), tc.attrs)
		})
	}
}

func TestAppStartOnce(t *testing.T) {
	tr := newTestTranslator()
	got := tr.send("rum", event("android", "vital", `"vital":{"id":"1","type":"app_launch","app_launch_metric":"ttid","duration":900000000,"startup_type":"warm_start"}`)+"\n"+
		event("android", "vital", `"vital":{"id":"2","type":"app_launch","app_launch_metric":"ttfd","duration":1500000000}`)+"\n"+
		event("android", "action", `"action":{"id":"3","type":"application_start","loading_time":950000000}`))
	if got.names() != "ouo.app.start,datadog.app_launch.ttfd" {
		t.Fatal(got.names())
	}
	wantAttrs(t, got.logs[0].Attributes(), map[string]any{"ouo.app.start.type": "warm", "ouo.app.start.duration_ms": 900.0})
	wantAttrs(t, got.logs[1].Attributes(), map[string]any{"ouo.datadog.duration_ms": 1500.0})
}

const appleStack = `0   libsystem_kernel.dylib              0x00000001aa000100 0x1aa000000 + 256\n1   TeaShop                             0x0000000104a1c2f0 0x104a00000 + 115440`

func TestMobileErrors(t *testing.T) {
	images := `"binary_images":[{"uuid":"AAAA","name":"TeaShop","is_system":false,"load_address":"0x104a00000","max_address":"0x104afffff","arch":"arm64"},
		{"uuid":"BBBB","name":"libsystem_kernel.dylib","is_system":true,"load_address":"0x1aa000000","max_address":"0x1aa0fffff"},
		{"uuid":"CCCC","name":"Unused","load_address":"0x1bb000000","max_address":"0x1bb0fffff"}],"meta":{"process":"TeaShop [123]"}`
	images = strings.ReplaceAll(images, "\n", "")
	for name, tc := range map[string]struct {
		source, error, more string
		names               string
		sev                 plog.SeverityNumber
		attrs               map[string]any
	}{
		"crash": {"ios", `{"id":"e","message":"SIGTRAP","type":"SIGTRAP (#0)","source":"source","source_type":"ios","is_crash":true,"category":"Exception","stack":"` + appleStack + `",` + images + `}`, "",
			"exception,session.end", plog.SeverityNumberFatal, map[string]any{
				"ouo.exception.fatal": true, "ouo.exception.handled": false, "ouo.exception.kind": "native",
				"ouo.crash.frames": `[{"instruction_addr":"0x00000001aa000100","image_addr":"0x1aa000000"},{"instruction_addr":"0x0000000104a1c2f0","image_addr":"0x104a00000"}]`,
				"ouo.crash.images": `[{"code_file":"TeaShop","debug_id":"AAAA","image_addr":"0x104a00000","image_size":1048575,"image_vmaddr":"0x100000000"},{"code_file":"libsystem_kernel.dylib","debug_id":"BBBB","image_addr":"0x1aa000000","image_size":1048575,"image_vmaddr":"0x0"}]`,
			}},
		"hang": {"ios", `{"id":"e","message":"App Hang","type":"AppHang","source":"source","category":"App Hang","is_crash":false}`, `,"freeze":{"duration":2500000000}`,
			"exception", plog.SeverityNumberError, map[string]any{"ouo.exception.kind": "hang", "ouo.hang.duration_ms": 2500.0, "ouo.exception.fatal": false}},
		"ANR": {"android", `{"id":"e","message":"Application Not Responding","type":"com.datadog.ANR","source":"source","category":"ANR","is_crash":false}`, "",
			"exception", plog.SeverityNumberError, map[string]any{"ouo.exception.kind": "hang", "ouo.hang.duration_ms": nil}},
		"watchdog": {"ios", `{"id":"e","message":"killed","type":"WatchdogTermination","source":"source","category":"Watchdog Termination","is_crash":true}`, "",
			"exception,session.end", plog.SeverityNumberFatal, map[string]any{"ouo.exception.kind": "termination"}},
		"handled": {"android", `{"id":"e","message":"no stock","type":"java.lang.IllegalStateException","source":"custom","handling":"handled","stack":"java.lang.IllegalStateException: no stock\n\tat a.b(C.kt:1)"}`, `,"context":{"sku":"T1"}`,
			"exception", plog.SeverityNumberError, map[string]any{"ouo.exception.kind": "captured", "ouo.exception.handled": true, "ouo.datadog.context.sku": "T1", "ouo.crash.frames": nil}},
		"React Native": {"react-native", `{"id":"e","message":"x","type":"TypeError","source":"source","source_type":"react-native","is_crash":true}`, "",
			"exception,session.end", plog.SeverityNumberFatal, map[string]any{"ouo.exception.kind": "uncaught"}},
		"request without an answer": {"ios", `{"id":"e","message":"timed out","type":"NSURLErrorDomain","source":"network","resource":{"method":"GET","url":"https://api.example/a?t=1","status_code":0}}`, "",
			"http.request.failed", plog.SeverityNumberError, map[string]any{"http.request.method": "GET", "url.full": "https://api.example/a?t=REDACTED", "error.message": "timed out", "http.response.status_code": nil}},
	} {
		t.Run(name, func(t *testing.T) {
			got := newTestTranslator().send("rum", event(tc.source, "error", `"error":`+tc.error+tc.more))
			if got.names() != tc.names {
				t.Fatalf("records %s", got.names())
			}
			if got.logs[0].SeverityNumber() != tc.sev {
				t.Error(got.logs[0].SeverityText())
			}
			wantAttrs(t, got.logs[0].Attributes(), tc.attrs)
			if strings.HasSuffix(tc.names, "session.end") {
				wantAttrs(t, got.logs[1].Attributes(), map[string]any{"ouo.session.end_reason": "crash"})
			}
			if (len(got.spans) == 1) != (name == "request without an answer") {
				t.Errorf("%d spans", len(got.spans))
			}
		})
	}
}

func TestResources(t *testing.T) {
	res := func(source, r, dd string) string {
		return event(source, "resource", `"resource":`+r+`,"_dd":{`+dd+`}`)
	}
	tr := newTestTranslator()
	got := tr.send("rum", res("ios", `{"id":"r1","type":"native","method":"get","url":"https://api.example:8443/a","status_code":503,"duration":5000000}`, `"trace_id":"66a1b2c300000000000000000000abcd","span_id":"255"`)+"\n"+
		res("ios", `{"id":"r2","type":"image","method":"GET","url":"https://api.example/b.png","status_code":200,"duration":1}`, "")+"\n"+
		res("browser", `{"id":"r3","type":"js","url":"https://shop.example/a.js"}`, ""))
	if got.names() != "http.request.failed,http.request" || len(got.spans) != 2 {
		t.Fatal(got.names(), len(got.spans))
	}
	sp := got.spans[0]
	if sp.TraceID().String() != "66a1b2c300000000000000000000abcd" || sp.SpanID().String() != "00000000000000ff" || got.logs[0].TraceID() != sp.TraceID() || got.logs[0].SpanID() != sp.SpanID() {
		t.Error("ids", sp.TraceID(), sp.SpanID())
	}
	if d := sp.EndTimestamp() - sp.StartTimestamp(); d != 5000000 {
		t.Error("duration", d)
	}
	wantAttrs(t, sp.Attributes(), map[string]any{"server.address": "api.example", "server.port": 8443, "http.request.method": "GET", "http.response.status_code": 503, "session.id": sidHex})
	if got.spans[1].TraceID().IsEmpty() || got.spans[1].SpanID().IsEmpty() {
		t.Error("a span without ids")
	}
	if tr.events["resource false"] != 1 || tr.events["resource true"] != 2 {
		t.Error(tr.events)
	}

	got = newTestTranslator().send("rum", res("browser", `{"id":"r3","type":"js","url":"https://shop.example/a.js?v=1","duration":7000000,"transfer_size":10}`, ""), func(j *job) { j.project.ResourceTiming = true })
	wantAttrs(t, got.one(t, "browser.resource_timing").Attributes(), map[string]any{"url.full": "https://shop.example/a.js?v=REDACTED", "ouo.datadog.resource.duration_ms": 7.0, "ouo.datadog.resource.transfer_size": 10})
}

// The last state of a view counts, in whatever order the states arrive.
func TestViewVersions(t *testing.T) {
	tr := newTestTranslator()
	got := tr.send("rum", viewEvent("browser", 2, `,"loading_type":"initial_load","time_spent":2000000000,"action":{"count":2}`, `,"usr":{"anonymous_id":"dev-1"}`))
	if got.names() != "session.start,browser.navigation" {
		t.Fatal(got.names())
	}
	wantAttrs(t, got.logs[0].Attributes(), map[string]any{"device.id": "dev-1", "ouo.session.started_at": at})
	if got = tr.send("rum", viewEvent("browser", 1, `,"action":{"count":1}`, "")); len(got.logs) != 0 {
		t.Error("an older state was reported: ", got.names())
	}
	update := fmt.Sprintf(`{"type":"view_update","date":%d,"source":"browser","session":{"id":%q},"view":{"id":%q,"time_spent":3000000000,"is_active":false,"largest_contentful_paint":2600000000},"_dd":{"document_version":3}}`, at, sid, vid)
	got = tr.send("rum", update)
	wantAttrs(t, got.one(t, "datadog.view").Attributes(), map[string]any{"ouo.datadog.view.action_count": 2, "ouo.datadog.view.time_spent_ms": 3000.0, "ouo.datadog.view.document_version": 3})
	wantAttrs(t, got.one(t, "browser.web_vital").Attributes(), map[string]any{"browser.web_vital.name": "lcp", "browser.web_vital.value": 2600.0, "browser.web_vital.rating": "needs-improvement"})
	// A view that goes on is reported again, with all the bridge knows of it.
	later := func(version int) string {
		return strings.NewReplacer(`"document_version":3`, fmt.Sprintf(`"document_version":%d`, version), "3000000000", "3500000000").Replace(update)
	}
	wantAttrs(t, tr.send("rum", later(4)).one(t, "datadog.view").Attributes(), map[string]any{"ouo.datadog.view.partial": nil, "ouo.datadog.view.time_spent_ms": 3500.0, "ouo.datadog.view.action_count": 2})
	// Once idle it is forgotten, and an update says that it is only one.
	tr.sweep(testNow.Add(time.Hour))
	var partial records
	if got = tr.send("rum", later(5)); len(got.logs) != 0 {
		t.Error("the whole view may still come: ", got.names())
	}
	partial.add(tr.sweep(testNow.Add(time.Hour)))
	wantAttrs(t, partial.one(t, "datadog.view").Attributes(), map[string]any{"ouo.datadog.view.partial": true, "ouo.datadog.view.time_spent_ms": 3500.0, "ouo.datadog.view.action_count": nil})
	// Later states are reported again; the web vitals are not.
	if got = tr.send("rum", viewEvent("browser", 6, `,"largest_contentful_paint":2600000000,"is_active":false`, "")); got.names() != "datadog.view" {
		t.Error(got.names())
	}
	var idle records
	idle.add(tr.sweep(testNow.Add(time.Hour)))
	if len(idle.logs) != 0 {
		t.Error("reported twice: ", idle.names())
	}
}

func TestIdleViewsAreReported(t *testing.T) {
	tr := newTestTranslator()
	tr.send("rum", viewEvent("ios", 1, `,"time_spent":1000000000,"refresh_rate_average":59.5`, `,"feature_flags":{"new":true}`))
	var got records
	got.add(tr.sweep(testNow.Add(9 * time.Minute)))
	if len(got.logs) != 0 {
		t.Fatal("too early")
	}
	got.add(tr.sweep(testNow.Add(10 * time.Minute)))
	wantAttrs(t, got.one(t, "datadog.view").Attributes(), map[string]any{"ouo.datadog.view.refresh_rate_average": 59.5, "ouo.datadog.feature_flag.new": true, "app.screen.name": "Cart"})

	tr = newTestTranslator()
	tr.send("rum", viewEvent("ios", 1, "", ""))
	got = records{}
	got.add(tr.finishAll())
	got.one(t, "datadog.view")
}

func TestScreens(t *testing.T) {
	screen := func(id, name string) string {
		return strings.NewReplacer(vid, id, `"name":"Cart"`, `"name":"`+name+`"`).Replace(viewEvent("android", 1, "", ""))
	}
	got := newTestTranslator().send("rum", screen("1", "ApplicationLaunch")+"\n"+screen("2", "Home")+"\n"+screen("3", "Cart"))
	if got.names() != "session.start,navigation,navigation" {
		t.Fatal(got.names())
	}
	wantAttrs(t, got.logs[1].Attributes(), map[string]any{"url.path": "/Home", "ouo.navigation.from": nil, "ouo.navigation.kind": "screen"})
	wantAttrs(t, got.logs[2].Attributes(), map[string]any{"url.path": "/Cart", "ouo.navigation.from": "/Home"})
}

func TestSessionEnd(t *testing.T) {
	for reason, spent := range map[string]time.Duration{"manual": time.Minute, "inactivity": 15 * time.Minute, "max_duration": 4 * time.Hour} {
		start := testNow.Add(-spent)
		ev := strings.Replace(viewEvent("browser", 1, fmt.Sprintf(`,"is_active":false,"time_spent":%d`, spent), ""), fmt.Sprint(at), fmt.Sprint(start.UnixMilli()), 1)
		ev = strings.Replace(ev, `"session":{`, `"session":{"is_active":false,`, 1)
		tr := newTestTranslator()
		got := tr.send("rum", ev)
		wantAttrs(t, got.one(t, "session.end").Attributes(), map[string]any{"ouo.session.end_reason": reason, "ouo.session.duration_ms": int(spent.Milliseconds()), "ouo.session.started_at": int(start.UnixMilli())})
		if got = tr.send("rum", strings.Replace(ev, `"document_version":1`, `"document_version":2`, 1)); strings.Contains(got.names(), "session.end") {
			t.Error("ended twice")
		}
	}
}

// After a restart the end of a view may come as an update first.
func TestWholeViewAfterItsUpdate(t *testing.T) {
	whole := viewEvent("android", 20, `,"is_active":false,"action":{"count":7}`, "")
	update := strings.Replace(viewEvent("android", 20, `,"is_active":false`, ""), `"view"`, `"view_update"`, 1)
	want := map[string]any{"ouo.datadog.view.partial": nil, "ouo.datadog.view.action_count": 7, "ouo.datadog.view.document_version": 20}
	tr := newTestTranslator()
	tr.send("rum", update)
	wantAttrs(t, tr.send("rum", whole).one(t, "datadog.view").Attributes(), want)
	// Even after the update alone was reported.
	tr = newTestTranslator()
	tr.send("rum", update)
	var got records
	got.add(tr.sweep(testNow.Add(time.Hour)))
	wantAttrs(t, got.one(t, "datadog.view").Attributes(), map[string]any{"ouo.datadog.view.partial": true})
	wantAttrs(t, tr.send("rum", whole).one(t, "datadog.view").Attributes(), want)
}

func TestViewWithoutVersionIsReportedOnce(t *testing.T) {
	tr := newTestTranslator()
	got := tr.send("rum", strings.Replace(viewEvent("browser", 1, `,"is_active":false`, ""), `"document_version":1`, "", 1))
	got.add(tr.finishAll())
	got.one(t, "datadog.view")
}

// The whole view may repeat, in a later request, an update that ended the view.
func TestWholeViewRepeatsAnUpdate(t *testing.T) {
	tr := newTestTranslator()
	got := tr.send("rum", viewEvent("android", 6, "", ""))
	got.logs = append(got.logs, tr.send("rum", strings.Replace(viewEvent("android", 7, `,"is_active":false`, ""), `"view"`, `"view_update"`, 1)).logs...)
	got.logs = append(got.logs, tr.send("rum", viewEvent("android", 7, `,"is_active":false`, "")).logs...)
	got.add(tr.finishAll())
	got.one(t, "datadog.view")
}

// Android skips versions; what those said is only in the next full view.
func TestSkippedVersion(t *testing.T) {
	update := strings.Replace(viewEvent("android", 7, `,"is_active":false,"time_spent":1000000`, ""), `"view"`, `"view_update"`, 1)
	whole := viewEvent("android", 7, `,"is_active":false,"action":{"count":3}`, "")
	for name, tc := range map[string]struct {
		last string
		want map[string]any
	}{
		"the whole view comes": {whole, map[string]any{"ouo.datadog.view.action_count": 3, "ouo.datadog.view.partial": nil}},
		"it does not":          {"", map[string]any{"ouo.datadog.view.action_count": 1, "ouo.datadog.view.partial": true}},
	} {
		tr := newTestTranslator()
		got := tr.send("rum", viewEvent("android", 5, `,"action":{"count":1}`, ""))
		got.logs = append(got.logs, tr.send("rum", update).logs...)
		if tc.last != "" {
			got.logs = append(got.logs, tr.send("rum", tc.last).logs...)
		}
		got.add(tr.sweep(testNow.Add(time.Hour)))
		t.Log(name)
		wantAttrs(t, got.one(t, "datadog.view").Attributes(), tc.want)
	}
}

// Android writes a state as an update and then, with the same version, in full.
func TestUpdateThenFullView(t *testing.T) {
	full := strings.Replace(viewEvent("android", 7, `,"is_active":false`, ""), `"`+sid+`"`, `"`+sid+`","is_active":false`, 1)
	update := strings.Replace(viewEvent("android", 7, `,"is_active":false`, ""), `"view"`, `"view_update"`, 1)
	for name, batches := range map[string][]string{"one request": {update + "\n" + full}, "two requests": {update, full}} {
		tr, names := newTestTranslator(), []string{}
		for _, b := range batches {
			names = append(names, tr.send("rum", b).names())
		}
		all := strings.Join(names, ",")
		if strings.Count(all, "session.end") != 1 || strings.Count(all, "datadog.view") != 1 {
			t.Errorf("%s: %s", name, all)
		}
	}
}

func TestPreviousSession(t *testing.T) {
	user := `,"usr":{"anonymous_id":"dev-1"}`
	next := strings.NewReplacer(sid, "00000000-0000-4000-8000-000000000001", fmt.Sprint(at), fmt.Sprint(at+1000)).Replace(viewEvent("browser", 1, "", user))
	// iOS: the first view of a session does not name the device.
	late := newTestTranslator()
	late.send("rum", viewEvent("browser", 1, "", ""))
	late.send("rum", viewEvent("browser", 2, "", user))
	wantAttrs(t, late.send("rum", next).one(t, "session.start").Attributes(), map[string]any{"session.previous_id": sidHex})
	tr := newTestTranslator()
	tr.send("rum", viewEvent("browser", 1, "", user))
	wantAttrs(t, tr.send("rum", next).one(t, "session.start").Attributes(), map[string]any{"session.previous_id": sidHex})
}

// A device whose clock is an hour behind sends batch_time with the request.
func TestClock(t *testing.T) {
	behind := func(j *job) { j.target.rawQuery = fmt.Sprintf("batch_time=%d", testNow.Add(-time.Hour).UnixMilli()) }
	ev := strings.Replace(sample, "1798052711000", fmt.Sprint(at-3600_000), 1)
	for name, tc := range map[string]struct {
		body string
		m    []func(*job)
		want time.Time
	}{
		"right":             {strings.Replace(sample, "1798052711000", fmt.Sprint(at), 1), nil, time.UnixMilli(at)},
		"behind":            {ev, []func(*job){behind}, time.UnixMilli(at)},
		"offline batch":     {ev, nil, time.UnixMilli(at - 3600_000)},
		"far in the future": {strings.Replace(sample, "1798052711000", fmt.Sprint(at+86400_000), 1), nil, testNow},
		"none":              {strings.Replace(sample, `"date":1798052711000,`, "", 1), nil, testNow},
		"nonsense":          {strings.Replace(sample, "1798052711000", `-1e300`, 1), nil, testNow},
	} {
		got := newTestTranslator().send("rum", tc.body, tc.m...)
		if ts := got.one(t, "signup").Timestamp().AsTime(); !ts.Equal(tc.want) {
			t.Errorf("%s: %v, want %v", name, ts, tc.want.UTC())
		}
	}
}

func TestLogs(t *testing.T) {
	tr := newTestTranslator()
	got := tr.send("logs", `{"date":1798052700000,"message":"at https://a.example/x?token=1","status":"warn","origin":"logger","session_id":"`+sid+`","session":{"id":"`+sid+`"},"view":{"id":"`+vid+`","url":"https://a.example/?b=2"},"usr":{"id":"u","email":"ada@example.com","name":"Ada"},"service":"store","sku":"T1","deep":{"a":1}}
{"message":"Fetch error","status":"error","origin":"network","error":{"stack":"{\"card\":\"4111\"}"}}`)
	if got.names() != "log,log" {
		t.Fatal(got.names())
	}
	if b := got.logs[0].Body().Str(); b != "at https://a.example/x?token=REDACTED" || got.logs[0].SeverityText() != "WARN" {
		t.Error(b, got.logs[0].SeverityText())
	}
	wantAttrs(t, got.logs[0].Attributes(), map[string]any{"session.id": sidHex, "enduser.id": "u", "ouo.datadog.context.sku": "T1"})
	wantAttrs(t, got.logs[1].Attributes(), map[string]any{"ouo.datadog.session_match": "none", "exception.stacktrace": nil})
	if s := describe(got); strings.Contains(s, "Ada") || strings.Contains(s, "ada@") || strings.Contains(s, "4111") {
		t.Error("personal data in a record: ", s)
	}

	// The mobile SDKs send an array with dotted names and RFC 3339 times.
	got = tr.send("logs", `[{"date":"2026-12-23T19:05:00.123Z","message":"hi","status":"info","service":"app","session_id":"`+sid+`","view.id":"`+vid+`","error.kind":"IOException","error.stack":"s","logger.name":"main","usr.id":"u","usr.email":"ada@example.com","version":"1","color":"red"}]`,
		func(j *job) { j.source = "ios" })
	lr := got.one(t, "log")
	wantAttrs(t, lr.Attributes(), map[string]any{"session.id": sidHex, "ouo.view.id": hexID(vid), "user.id": "u", "exception.type": "IOException", "ouo.datadog.log.logger": "main", "ouo.datadog.context.color": "red", "ouo.datadog.context.usr.email": nil})
	if ts := lr.Timestamp().AsTime().UnixMilli(); ts != 1798052700123 {
		t.Error(ts)
	}
}

func TestSpans(t *testing.T) {
	ios := `{"spans":[{"trace_id":"abcd","span_id":"ff","parent_id":"0","name":"checkout","service":"app","resource":"checkout","start":1798052700000000000,"duration":5000000,"error":1,"type":"custom","metrics._sampling_priority_v1":1,"meta._dd.p.tid":"66a1b2c300000000","meta._dd.session.id":"` + sid + `","meta._dd.source":"ios","meta.version":"1.2","meta.view.name":"Cart","meta.usr.id":"u","meta.usr.email":"ada@example.com","meta.sku":"T1"}],"env":"test"}`
	android := `{"spans":[{"trace_id":"000000000000abcd","span_id":"00000000000000fe","parent_id":"00000000000000ff","name":"okhttp.request","service":"app","resource":"https://api.example/a?t=1","start":1798052700000000000,"duration":5000000,"error":0,"meta":{"_dd.p.tid":"66a1b2c300000000","_dd":{"source":"android"},"span.kind":"client","http.url":"https://api.example/a?t=1","http.method":"GET","http.status_code":"200","version":"1.2","session_id":"s","thread.name":"main","_sample_rate":"1","sku":"T2"},"metrics":{}}],"env":"test"}`
	got := newTestTranslator().send("spans", ios+"\n"+android)
	if len(got.spans) != 2 {
		t.Fatal(len(got.spans))
	}
	a, b := got.spans[0], got.spans[1]
	if a.TraceID().String() != "66a1b2c300000000000000000000abcd" || b.TraceID() != a.TraceID() || b.ParentSpanID() != a.SpanID() || !a.ParentSpanID().IsEmpty() {
		t.Error("ids", a.TraceID(), b.TraceID(), b.ParentSpanID())
	}
	if a.Status().Code().String() != "Error" || b.Kind().String() != "Client" || a.EndTimestamp()-a.StartTimestamp() != 5000000 {
		t.Error(a.Status().Code(), b.Kind())
	}
	wantAttrs(t, a.Attributes(), map[string]any{"session.id": sidHex, "user.id": "u", "app.screen.name": "Cart", "ouo.datadog.context.sku": "T1", "ouo.datadog.context.usr.email": nil})
	wantAttrs(t, b.Attributes(), map[string]any{"url.full": "https://api.example/a?t=REDACTED", "http.response.status_code": 200, "ouo.datadog.context.sku": "T2",
		"ouo.datadog.context.session_id": nil, "ouo.datadog.context.thread.name": nil, "ouo.datadog.context._sample_rate": nil})
	wantAttrs(t, got.res[0], map[string]any{"ouo.platform": "mobile", "service.version": "1.2", "deployment.environment.name": "test", "telemetry.sdk.name": "datadog-ios"})
	if s := describe(got); strings.Contains(s, "ada@") {
		t.Error("personal data in a span")
	}
}

func TestResentRequestsAreSkipped(t *testing.T) {
	tr := newTestTranslator()
	tr.send("rum", sample)
	if got := tr.send("rum", sample); len(got.logs) != 0 || tr.drops["duplicate"] != 1 {
		t.Error(got.names(), tr.drops)
	}
	if got := tr.send("rum", sample, func(j *job) { j.project.OuoProjectID = "other" }); len(got.logs) != 1 {
		t.Error("another project's request taken for a resend")
	}
}

func TestOddInput(t *testing.T) {
	for name, tc := range map[string]struct {
		track, body string
		records     int
		drop        string
	}{
		"empty":                       {"rum", " \n", 0, "malformed"},
		"HTML":                        {"rum", "<html>", 0, "malformed"},
		"one bad line of two":         {"rum", "{\n" + sample, 1, "malformed"},
		"not an object":               {"rum", `"x"`, 0, "malformed"},
		"another type for a field":    {"rum", strings.Replace(sample, `"store"`, `{"a":[1]}`, 1), 1, ""},
		"context is a list":           {"rum", strings.Replace(sample, `{"plan":"pro"}`, `[1,2]`, 1), 1, ""},
		"no action":                   {"rum", event("ios", "action", `"action":7`), 1, ""},
		"no session":                  {"rum", `{"type":"action","action":{"type":"custom","target":{"name":"a"}}}`, 1, ""},
		"unknown type":                {"rum", `{"type":"hologram"}`, 0, ""},
		"cut gzip":                    {"rum", string(gz(t, sample)[:30]), 0, "encoding"},
		"gzip":                        {"rum", string(gz(t, sample)), 1, ""},
		"logs are no array of events": {"logs", `[1,"a",null]`, 1, "malformed"},
		"spans of null":               {"spans", `{"spans":[null,1,{}]}`, 0, ""},
		"replay without multipart":    {"replay", "x", 0, "replay_malformed"},
		"a huge event":                {"rum", sample + "\n" + strings.Repeat("x", maxEventBytes+1), 1, "event_too_large"},
		"too many events":             {"rum", strings.Repeat("{\"type\":\"transition\"}\n", maxEvents+1), 0, "too_many_events"},
	} {
		tr := newTestTranslator()
		got := tr.send(tc.track, tc.body)
		if len(got.logs)+len(got.spans) != tc.records || (tc.drop == "") != (len(tr.drops) == 0) || tc.drop != "" && tr.drops[tc.drop] == 0 {
			t.Errorf("%s: %d records %s, drops %v", name, len(got.logs), got.names(), tr.drops)
		}
	}
}

func TestStateIsBounded(t *testing.T) {
	tr := newTestTranslator()
	reported := 0
	for i := range 500 {
		r := strings.NewReplacer(sid, fmt.Sprintf("00000000-0000-4000-8000-%012d", i), vid, fmt.Sprintf("00000000-0000-4000-9000-%012d", i))
		got := tr.send("rum", r.Replace(viewEvent("browser", 1, "", "")))
		reported += strings.Count(got.names(), "datadog.view")
	}
	got := records{}
	got.add(tr.finishAll())
	s := tr.sessions
	if len(s.byKey) > 101 || s.lru.Len() != len(s.byKey) || s.views != len(s.byKey) || s.pending.Len() != 0 || s.pendingBytes != 0 {
		t.Errorf("%d sessions, %d in the list, %d views, %d pending, %d bytes", len(s.byKey), s.lru.Len(), s.views, s.pending.Len(), s.pendingBytes)
	}
	if n := reported + strings.Count(got.names(), "datadog.view"); n != 500 {
		t.Errorf("%d of 500 views reported", n)
	}
	// Many views in one session count as well.
	for i := range 1000 {
		tr.send("rum", strings.Replace(viewEvent("browser", 1, "", ""), vid, fmt.Sprintf("00000000-0000-4000-9000-%012d", i), 1))
	}
	if tr.sweep(testNow); s.views > 4*100 {
		t.Errorf("%d views", s.views)
	}
	// A long flag is not kept.
	tr = newTestTranslator()
	tr.send("rum", viewEvent("browser", 1, "", `,"feature_flags":{"a":"`+strings.Repeat("x", 500_000)+`"}`))
	if n := tr.sessions.pendingBytes; n > 10_000 {
		t.Errorf("%d bytes kept", n)
	}
}

// No query value of a URL leaves, wherever the SDK or the app wrote it.
func TestNoQueryValues(t *testing.T) {
	const u = `https://api.shop/x?token=SECRET#SECRET`
	for _, source := range []string{"browser", "android", "ios"} {
		for name, in := range map[string][2]string{
			"network error": {"rum", event(source, "error", `"error":{"id":"e","source":"network","message":"GET `+u+`","resource":{"method":"GET","url":"`+u+`","status_code":0}}`)},
			"exception":     {"rum", event(source, "error", `"error":{"id":"e","source":"source","message":"bad `+u+`","stack":"X: `+u+`\n at a","causes":[{"message":"`+u+`"}]}`)},
			"custom":        {"rum", event(source, "action", `"action":{"type":"custom","target":{"name":"`+u+`"}},"context":{"link":"shop://pay?token=SECRET","url.full":"`+u+`","request_url.full":"`+u+`"}`)},
			"log":           {"logs", fmt.Sprintf(`{"date":%d,"message":"GET %s","status":"error","link":%q,"error":{"message":%q,"stack":%q}}`, at, u, u, u, u)},
			"span":          {"spans", `{"spans":[{"trace_id":"1","span_id":"2","name":"GET ` + u + `","resource":"GET ` + u + `","start":1,"meta":{"http.url":"` + u + `","link":"` + u + `"}}]}`},
		} {
			out := newTestTranslator().translate(job{project: testProject(), target: target{track: in[0]}, source: source, body: []byte(in[1]), receivedAt: testNow})
			if len(out) == 0 {
				t.Errorf("%s %s: nothing translated", source, name)
			}
			for _, b := range out {
				raw, _ := (&plog.JSONMarshaler{}).MarshalLogs(b.logsOrEmpty())
				spans, _ := (&ptrace.JSONMarshaler{}).MarshalTraces(b.tracesOrEmpty())
				if strings.Contains(string(raw)+string(spans), "SECRET") {
					t.Errorf("%s %s: %s%s", source, name, raw, spans)
				}
			}
		}
	}
}

func (b batch) logsOrEmpty() plog.Logs {
	if b.isSpans {
		return plog.NewLogs()
	}
	return b.logs
}

func (b batch) tracesOrEmpty() ptrace.Traces {
	if b.isSpans {
		return b.traces
	}
	return ptrace.NewTraces()
}

// An app's own attributes lie beside the SDK's fields.
func TestLogFieldsAreExact(t *testing.T) {
	tr := newTestTranslator()
	got := tr.send("logs", fmt.Sprintf(`{"date":%d,"message":"payment failed","status":"error","session_id":%q,"Message":"app","Status":"debug","\u017ftatus":"debug","Date":5,"Session_id":"zzz","ERROR":{"stack":"x"}}`, at, sid))
	lr := got.one(t, "log")
	if lr.Body().Str() != "payment failed" || lr.SeverityText() != "ERROR" || lr.Timestamp().AsTime().UnixMilli() != at {
		t.Error(lr.Body().Str(), lr.SeverityText(), lr.Timestamp())
	}
	wantAttrs(t, lr.Attributes(), map[string]any{"session.id": sidHex, "exception.stacktrace": nil, "ouo.datadog.context.Message": "app", "ouo.datadog.context.Status": "debug"})
}

// Loki refuses a record with more than 64 KiB of attributes.
func TestRecordsFitLoki(t *testing.T) {
	var stack, images strings.Builder
	for i := range 2000 {
		fmt.Fprintf(&stack, `%d   Lib%d   0x%016x 0x%x + 16\n`, i, i, 0x100000000+i*4096+16, 0x100000000+i*4096)
		fmt.Fprintf(&images, `{"uuid":"480EC830-2694-3017-BEA4-230C8818DDED","name":"%s%d","load_address":"0x%x","max_address":"0x%x"},`, strings.Repeat("L", 100), i, 0x100000000+i*4096, 0x100000000+i*4096+4095)
	}
	long := strings.Repeat("x", 900_000)
	for name, body := range map[string]string{
		"crash":    event("ios", "error", `"error":{"id":"`+long[:9000]+`","is_crash":true,"message":"`+long[:90_000]+`","stack":"`+stack.String()+`","binary_images":[`+strings.TrimSuffix(images.String(), ",")+`]}`),
		"event id": event("browser", "action", `"action":{"id":"`+long+`","type":"custom","target":{"name":"x"}}`),
		"urls":     event("ios", "error", `"error":{"source":"network","message":"`+long+`","resource":{"url":"https://a/?`+strings.Repeat("a=&", 5000)+`"}}`),
	} {
		got := newTestTranslator().send("rum", body)
		if len(got.logs) == 0 {
			t.Errorf("%s: no record", name)
		}
		for _, lr := range got.logs {
			size := 0
			for k, v := range lr.Attributes().All() {
				size += len(k) + len(v.AsString())
			}
			if size > maxRecordBytes {
				t.Errorf("%s: %s has %d bytes", name, lr.EventName(), size)
			}
			if name == "crash" && lr.EventName() == "exception" {
				_, frames := lr.Attributes().Get("ouo.crash.frames")
				_, images := lr.Attributes().Get("ouo.crash.images")
				if frames != images {
					t.Error("frames without images")
				}
			}
			if id, ok := lr.Attributes().Get("ouo.datadog.event_id"); ok && len(id.AsString()) > maxNameBytes {
				t.Errorf("%s: an id of %d bytes", name, len(id.AsString()))
			}
		}
	}
}

// Many short sessions with long URLs: little to send, much to keep and to write.
func TestLongURLs(t *testing.T) {
	tr := newTestTranslator()
	tr.sessions.cfg.MaxSessions = 100_000
	long := "https://a/" + strings.Repeat("a", 16_000)
	before := inUse()
	for q := range 4 {
		var b strings.Builder
		for i := range 2500 {
			r := strings.NewReplacer(sid, fmt.Sprintf("s%d-%d", q, i), "https://shop.example/", long)
			b.WriteString(r.Replace(viewEvent("browser", 1, `,"is_active":false,"first_byte":1`, "")) + "\n")
		}
		size := 0
		for _, batch := range tr.translate(job{project: testProject(), target: target{track: "rum"}, body: gz(t, b.String()), receivedAt: testNow}) {
			n := (&plog.ProtoMarshaler{}).LogsSize(batch.logs)
			if size += n; n > maxBatchBytes+maxReplayChunk {
				t.Errorf("an export of %d MiB", n>>20)
			}
		}
		if size > maxOutputBytes*5/4 {
			t.Errorf("%d MiB from one request", size>>20)
		}
	}
	if tr.drops["output_too_large"] == 0 {
		t.Error("nothing was cut")
	}
	tr.sweep(testNow)
	if n := tr.sessions.pendingBytes; n > maxPendingBytes {
		t.Errorf("%d MiB of states", n>>20)
	}
	for range 50 {
		tr.sweep(testNow.Add(time.Hour))
	}
	if n := tr.sessions.pendingBytes; n != 0 || tr.sessions.views != 10_000 {
		t.Errorf("%d bytes, %d views", n, tr.sessions.views)
	}
	if n := int64(inUse()-before) >> 20; n > 50 {
		t.Errorf("%d MiB kept for idle views", n)
	}
	runtime.KeepAlive(tr)
}

func inUse() uint64 {
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapAlloc
}

func allocated(f func()) uint64 {
	var a, b runtime.MemStats
	runtime.ReadMemStats(&a)
	f()
	runtime.ReadMemStats(&b)
	return b.TotalAlloc - a.TotalAlloc
}

// Small input must not become many times its size (review of PR 252).
func TestMemory(t *testing.T) {
	zeros := func(n int) string { return string(gz(t, strings.Repeat("0", n))) }
	for name, tc := range map[string]struct {
		track, body string
		limit       uint64
	}{
		"inflation":        {"rum", zeros(60 << 20), 200 << 20},
		"empty objects":    {"logs", "[" + strings.Repeat("{},", 5<<20) + "{}]", 500 << 20},
		"causes":           {"rum", event("browser", "error", `"error":{"causes":[`+strings.Repeat("{},", 300_000)+`{}]}`), 60 << 20},
		"context":          {"rum", event("ios", "action", `"action":{"type":"custom"},"context":{`+strings.Repeat(`"a":1,`, 150_000)+`"b":1}`), 60 << 20},
		"empty spans":      {"spans", string(gz(t, strings.Repeat(`{"spans":[`+strings.Repeat("{},", 9999)+"{}]}\n", 1000))), 500 << 20},
		"many short lines": {"rum", strings.Repeat("{}\n", 5<<20), 200 << 20},
	} {
		tr := newTestTranslator()
		started := time.Now()
		if n := allocated(func() { tr.send(tc.track, tc.body) }); n > tc.limit {
			t.Errorf("%s: %d MiB for a body of %d KiB", name, n>>20, len(tc.body)>>10)
		}
		if d := time.Since(started); d > 5*time.Second {
			t.Errorf("%s: took %v", name, d)
		}
	}
}

func FuzzTranslate(f *testing.F) {
	f.Add(uint8(0), []byte(sample))
	f.Add(uint8(0), []byte(viewEvent("browser", 3, `,"is_active":false,"custom_timings":{"a":1}`, "")))
	f.Add(uint8(0), []byte(event("ios", "error", `"error":{"is_crash":true,"stack":"`+appleStack+`","binary_images":[{"name":"TeaShop","load_address":"0x104a00000","max_address":"0x104afffff"}]}`)))
	f.Add(uint8(0), []byte(event("ios", "resource", `"resource":{"method":"GET","url":"https://a:b@c/d?e=f","status_code":1e99,"duration":1e300}`)))
	f.Add(uint8(1), []byte(`[{"message":"a","date":"2026-12-23T19:05:00Z"}]`))
	f.Add(uint8(2), []byte(`{"spans":[{"trace_id":"a","span_id":"b","start":1,"meta":{"a":{"b":"c"}}}]}`))
	f.Add(uint8(3), []byte("--b\r\nContent-Disposition: form-data; name=\"event\"\r\n\r\n{\"session\":{\"id\":\"a\"},\"view\":{\"id\":\"b\"},\"index_in_view\":3}\r\n--b\r\nContent-Disposition: form-data; name=\"segment\"\r\n\r\n{}\r\n--b--"))
	tracks := []string{"rum", "logs", "spans", "replay"}
	f.Fuzz(func(t *testing.T, track uint8, body []byte) {
		tr := newTestTranslator()
		tr.limit = 1 << 20
		var got records
		got.add(tr.translate(job{project: testProject(), target: target{track: tracks[int(track)%4]}, contentType: `multipart/form-data; boundary=b`, body: slices.Clone(body), receivedAt: testNow}))
		got.add(tr.finishAll())
		for _, lr := range got.logs {
			if d := lr.Timestamp().AsTime().Sub(testNow); d > maxFuture+365*24*time.Hour {
				t.Errorf("a record of %v", lr.Timestamp().AsTime())
			}
			if lr.EventName() == "" {
				t.Error("a record without a name")
			}
		}
		for _, sp := range got.spans {
			if sp.TraceID().IsEmpty() || sp.SpanID().IsEmpty() || sp.EndTimestamp() < sp.StartTimestamp() {
				t.Error("an invalid span")
			}
		}
	})
}

func FuzzTarget(f *testing.F) {
	for _, s := range []string{rumPath, rumProxy, "/?ddforward=%2F%2Fevil%2Fapi%2Fv2%2Frum", "/api/v2/%2e%2e/x", "/?ddforward=/api/v2/a?b#c"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		req, err := http.NewRequest(http.MethodPost, "http://bridge.example"+s, nil)
		if err != nil {
			return
		}
		got, err := parseTarget(req)
		if err != nil {
			return
		}
		// What the bridge sends is on the host of its configuration, below /api/v.
		out, err := http.NewRequest(http.MethodPost, "https://intake.example/base"+got.path+"?"+got.rawQuery, nil)
		if err != nil || out.URL.Host != "intake.example" || !strings.HasPrefix(path.Clean(out.URL.Path), "/base/api/v") || out.URL.Fragment != "" {
			t.Errorf("%q becomes %q (%v)", s, got, err)
		}
	})
}
