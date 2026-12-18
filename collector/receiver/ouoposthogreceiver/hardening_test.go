package ouoposthogreceiver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

// The tests in this file are the inputs of the review of PR 252: slow clients,
// bodies whose project cannot be read, cookies and hostile input.

// slowReader hands out a body in pieces, with a pause before each.
type slowReader struct {
	parts []string
	pause time.Duration
}

func (s *slowReader) Read(p []byte) (int, error) {
	if len(s.parts) == 0 {
		return 0, io.EOF
	}
	time.Sleep(s.pause)
	n := copy(p, s.parts[0])
	if s.parts[0] = s.parts[0][n:]; s.parts[0] == "" {
		s.parts = s.parts[1:]
	}
	return n, nil
}

// An upload over confighttp's default 30 s reached PostHog while the SDK got
// no answer, so it sent the batch again.
func TestSlowUploadGetsItsAnswer(t *testing.T) {
	if testing.Short() {
		t.Skip("takes 33 s")
	}
	t.Parallel()
	up := newUpstream(t, nil)
	h := start(t, up.URL)
	half := len(sampleBatch) / 2
	resp, err := h.client.Post(h.base+"/batch", "application/json",
		&slowReader{parts: []string{sampleBatch[:half], sampleBatch[half:]}, pause: 16500 * time.Millisecond})
	if err != nil {
		t.Fatalf("PostHog got %d requests, the SDK no answer: %v", len(up.requests()), err)
	}
	defer resp.Body.Close()
	if b, err := io.ReadAll(resp.Body); err != nil || string(b) != `{"status":"Ok"}` {
		t.Errorf("answer %q %v", b, err)
	}
}

type unreadableBody struct {
	target, encoding string
	body             []byte
}

// unreadable are bodies whose project the bridge cannot read; PostHog can.
func unreadable(t *testing.T) map[string]unreadableBody {
	big := `[{"event":"$snapshot","properties":{"$snapshot_data":[` + strings.Repeat(`{"a":"`+strings.Repeat("0123456789", 100)+`"},`, 22<<10) + `{}]},"api_key":"phc_test"}]`
	return map[string]unreadableBody{
		"lz64":                   {target: "/e/?compression=lz64", body: []byte("data=N4Ig")},
		"zstd":                   {target: "/batch/", encoding: "zstd", body: []byte{0x28, 0xb5, 0x2f, 0xfd, 0x04, 0x00}},
		"token behind the limit": {target: "/s/", body: gz(t, randomish(big))},
		"cut gzip":               {target: "/e/", body: gz(t, sampleBatch)[:20]},
		"not JSON":               {target: "/e/", body: []byte("<html>")},
	}
}

func TestUnreadableProjectIsForwarded(t *testing.T) {
	for name, tc := range unreadable(t) {
		for _, passthrough := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, passthrough %v", name, passthrough), func(t *testing.T) {
				up, pass := newUpstream(t, nil), newUpstream(t, nil)
				want := up
				h := start(t, up.URL, func(c *Config) {
					if passthrough {
						c.PassthroughUpstream, want = pass.URL, pass
					}
				})
				resp, _ := h.do(http.MethodPost, tc.target, map[string]string{"Content-Encoding": tc.encoding}, tc.body)
				if resp.StatusCode != http.StatusOK {
					t.Errorf("status %d", resp.StatusCode)
				}
				if r := want.requests(); len(r) != 1 || !bytes.Equal(r[0].body, tc.body) {
					t.Errorf("%d requests forwarded", len(r))
				}
				if n := len(up.requests()) + len(pass.requests()); n != 1 {
					t.Errorf("%d requests over both upstreams", n)
				}
				h.stop()
				if len(h.names()) != 0 || h.metric("ouo_posthog_translate_dropped_total", map[string]string{"reason": "encoding"}) != 1 {
					t.Error("expected no record and one encoding drop")
				}
			})
		}
	}
}

// Without a token the bridge cannot tell whose upstream a body is for: with
// several, only the operator can, by naming a passthrough upstream.
func TestUnreadableProjectOfSeveral(t *testing.T) {
	bodies := unreadable(t)
	for name, tc := range map[string]struct {
		a, b string // upstream of the first and the second row; "" is a PostHog of its own
		ok   bool   // valid without passthrough_upstream
	}{
		"first answers locally": {a: upstreamNone},
		"other answers locally": {b: upstreamNone},
		"two PostHogs":          {},
		"one PostHog":           {a: "shared", b: "shared/", ok: true},
		"all answer locally":    {a: upstreamNone, b: upstreamNone, ok: true},
	} {
		t.Run(name, func(t *testing.T) {
			ups := []*fakeUpstream{newUpstream(t, nil), newUpstream(t, nil)}
			rows := func(c *Config) {
				for i, u := range []string{tc.a, tc.b} {
					if rest, shared := strings.CutPrefix(u, "shared"); shared {
						u = ups[0].URL + rest
					} else if u == "" {
						u = ups[i].URL
					}
					row := ProjectConfig{Tokens: []string{fmt.Sprint("phc_", i)}, Upstream: u, OuoProjectID: fmt.Sprint("p", i), ServiceName: "s"}
					c.Projects = append(c.Projects[:i], row)
				}
			}
			cfg := createDefaultConfig().(*Config)
			rows(cfg)
			if err := cfg.Validate(); (err == nil) != tc.ok || err != nil && !strings.Contains(err.Error(), "passthrough_upstream is required") {
				t.Fatalf("without passthrough_upstream: %v", err)
			}
			pass := newUpstream(t, nil)
			h := start(t, "", rows, func(c *Config) {
				if !tc.ok {
					c.PassthroughUpstream = pass.URL
				}
			})
			for name, b := range bodies {
				if resp, _ := h.do(http.MethodPost, b.target, map[string]string{"Content-Encoding": b.encoding}, b.body); resp.StatusCode != http.StatusOK {
					t.Errorf("%s: status %d", name, resp.StatusCode)
				}
			}
			want := [3]int{0, 0, len(bodies)}
			if tc.ok {
				want = [3]int{len(bodies), 0, 0}
				if tc.a == upstreamNone {
					want[0] = 0
				}
			}
			if got := [3]int{len(ups[0].requests()), len(ups[1].requests()), len(pass.requests())}; got != want {
				t.Errorf("requests at the first, second and passthrough upstream %v, want %v", got, want)
			}
		})
	}
}

// randomish keeps a repetitive text under the 20x rule: every block of digits differs.
func randomish(s string) string {
	b, x := []byte(s), uint32(1)
	for i, c := range b {
		if c >= '0' && c <= '9' {
			x = x*1664525 + 1013904223
			b[i] = "0123456789abcdef"[x>>28]
		}
	}
	return string(b)
}

// encoding/json matches struct fields without regard to case, so the app's own
// property replaced the project token.
func TestTokenKeyIsExact(t *testing.T) {
	up := newUpstream(t, nil)
	h := start(t, up.URL)
	for _, body := range []string{
		`[{"event":"x","properties":{"token":"phc_test","Token":"abc","$lib":"web"}}]`,
		`[{"event":"y","properties":{"TOKEN":1,"token":"phc_test","$lib":"web"}},{"event":"z","properties":{"token":"phc_test","toKen":"b","$lib":"web"}}]`,
	} {
		if resp, _ := h.do(http.MethodPost, "/e/", nil, []byte(body)); resp.StatusCode != http.StatusOK {
			t.Errorf("status %d for %s", resp.StatusCode, body)
		}
	}
	h.stop()
	if got := strings.Join(h.names(), ","); got != "x,y,z" {
		t.Errorf("records %s", got)
	}
}

func TestCookiesStayAtTheBridge(t *testing.T) {
	up, pass := newUpstream(t, nil), newUpstream(t, nil)
	h := start(t, up.URL, func(c *Config) { c.PassthroughUpstream = pass.URL })
	cookie := map[string]string{"Cookie": "app_session=SECRET", "X-Kept": "1"}
	h.do(http.MethodPost, "/e/?beacon=1", cookie, []byte(sampleBatch))
	h.do(http.MethodPost, "/e/", cookie, []byte(`{"api_key":"phc_x"}`))
	for _, r := range append(up.requests(), pass.requests()...) {
		if r.header["Cookie"] != nil || r.header.Get("X-Kept") != "1" {
			t.Errorf("%s: %v", r.uri, r.header)
		}
	}
	if len(up.requests()) != 1 || len(pass.requests()) != 1 {
		t.Error("expected one request each")
	}
}

// Each of these made parseChain quadratic: 64 KB took 14 s.
func TestElementsChainIsLinear(t *testing.T) {
	for _, unit := range []string{":attr_", ":a", `:b="`, ";a:b", ";", `:b="\"`, `a:b="c";`, `\`, ":attr_;"} {
		chain := "a" + strings.Repeat(unit, 4<<20/len(unit))
		began := time.Now()
		els := parseChain(chain)
		if d := time.Since(began); d > 2*time.Second {
			t.Errorf("%q: %v for 4 MiB", unit, d)
		}
		if len(els) > maxElements {
			t.Errorf("%q: %d elements", unit, len(els))
		}
	}
}

// allocated is how many bytes f allocates in all, which bounds its peak.
func allocated(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// The token is looked up before anything is known about the sender.
func TestTokenSearchMemory(t *testing.T) {
	for name, text := range map[string]string{
		"bomb in one string": `{"x":"` + strings.Repeat("a", 31<<20) + `"}`,
		"bomb of objects":    `{"x":[` + strings.Repeat("{},", 10<<20) + `{}]}`,
		"form bomb":          "data=" + strings.Repeat("A", 31<<20),
	} {
		body := gz(t, text)
		req := httptest.NewRequest(http.MethodPost, "/e/", nil)
		if n := allocated(func() { requestToken(req, body, 20<<20) }); n > 1<<20 {
			t.Errorf("%s: %d bytes of gzip made %d KiB of allocations", name, len(body), n>>10)
		}
	}
	// Within the 20x rule the cost does not follow the body's size either.
	body := []byte(`[{"properties":{"$snapshot_data":[` + strings.Repeat(`{"a":1},`, 1<<18) + `{}],"token":"phc_test"}}]`)
	req := httptest.NewRequest(http.MethodPost, "/s/", nil)
	if n := allocated(func() { requestToken(req, body, 20<<20) }); n > 1<<20 {
		t.Errorf("large body: %d KiB", n>>10)
	}
}

// A few bytes per element used to become hundreds.
func TestTranslationMemory(t *testing.T) {
	many := func(unit string) string { return strings.TrimSuffix(strings.Repeat(unit, 1<<20/len(unit)), ",") }
	var keys strings.Builder
	for i := 0; keys.Len() < 1<<20; i++ {
		fmt.Fprintf(&keys, `"%x":1,`, i)
	}
	event := func(lib, name, prop string) string {
		return `{"api_key":"phc_test","batch":[{"event":"` + name + `","properties":{"$lib":"` + lib + `","$session_id":"s",` + prop + `}}]}`
	}
	for name, tc := range map[string]struct {
		class class
		body  string
	}{
		"empty events":      {classEvents, `{"api_key":"phc_test","batch":[` + many("{},") + `]}`},
		"empty events, raw": {classEvents, `[` + many("{},") + `]`},
		"small events":      {classEvents, `{"api_key":"phc_test","batch":[` + many(`{"event":"a","properties":{"$lib":"web"}},`) + `]}`},
		"properties":        {classEvents, event("web", "a", keys.String()+`"z":1`)},
		"snapshot data":     {classReplay, event("web", "$snapshot", `"$snapshot_data":[`+many("{},")+`]`)},
		"exceptions":        {classEvents, event("web", "$exception", `"$exception_list":[`+many("{},")+`]`)},
		"frames":            {classEvents, event("web", "$exception", `"$exception_list":[{"stacktrace":{"frames":[`+many("{},")+`]}}]`)},
		"exceptions, frames": {classEvents, event("web", "$exception", `"$exception_list":[`+
			many(`{"stacktrace":{"frames":[`+strings.TrimSuffix(strings.Repeat("{},", 4000), ",")+`]}},`)+`]`)},
		"debug images": {classEvents, event("posthog-ios", "$exception", `"$exception_list":[{}],"$debug_images":[`+many("{},")+`]`)},
		"elements":     {classEvents, event("web", "$autocapture", `"$elements":[`+many("{},")+`]`)},
		"chain":        {classEvents, event("web", "$autocapture", `"$elements_chain":"`+many(";")+`"`)},
		"url":          {classEvents, event("web", "a", `"$current_url":"/?`+many("&")+`"`)},
		"selector":     {classEvents, event("web", "$web_vitals", `"$web_vitals_INP_value":1,"$web_vitals_INP_event":{"attribution":{"interactionTarget":"`+many(">")+`"}}`)},
		"logs":         {classLogs, `{"resourceLogs":[` + many("{},") + `]}`},
		"log records":  {classLogs, `{"resourceLogs":[{"scopeLogs":[{"logRecords":[` + many("{},") + `]}]}]}`},
	} {
		t.Run(name, func(t *testing.T) {
			tt := newTestTranslator(t)
			j := job{project: testProject(), class: tc.class, token: testToken, body: []byte(tc.body), query: url.Values{}, receivedAt: testNow}
			if n := allocated(func() { tt.translate(j) }); n > 40<<20 {
				t.Errorf("%d MiB allocated for %d MiB", n>>20, len(tc.body)>>20)
			}
		})
	}
}

func TestTooManyEvents(t *testing.T) {
	tt := newTestTranslator(t)
	events := make([]string, maxEvents+1)
	for i := range events {
		events[i] = fmt.Sprintf(`{"uuid":"%d","event":"a","properties":{"$lib":"web"}}`, i)
	}
	recs := tt.body(classEvents, testNow, `{"api_key":"phc_test","batch":[`+strings.Join(events, ",")+`]}`)
	if len(recs) != maxEvents || tt.drops["too_many_events"] != 1 {
		t.Errorf("%d records, drops %v", len(recs), tt.drops)
	}
}

// The 64 MiB of inflated recording are for the whole request: a worker that
// inflates them once per event stands still for minutes.
func TestReplayInflationIsPerRequest(t *testing.T) {
	tt := newTestTranslator(t)
	quoted, _ := json.Marshal(latin1(t, strings.Repeat(" a", 12<<20)))
	packed := string(quoted)
	event := func(uuid string) string {
		return `{"uuid":"` + uuid + `","event":"$snapshot","properties":{"$lib":"web","$session_id":"` + sid + `","$snapshot_data":[{"type":2,"timestamp":1794281369224,"cv":"2024-10","data":` +
			packed + `}]}}`
	}
	tt.body(classReplay, testNow, `{"api_key":"phc_test","batch":[`+event("1")+`,`+event("2")+`,`+event("3")+`]}`)
	if tt.drops["replay_too_large"] != 1 {
		t.Errorf("drops %v", tt.drops)
	}
}

// What fails to inflate costs the worker as much as what does not.
func TestFailedInflationCounts(t *testing.T) {
	for name, tc := range map[string]struct{ size, cut int }{
		"cut gzip": {20 << 20, 8}, "over the limit": {maxInflated + 1, 0},
	} {
		tt := newTestTranslator(t)
		packed := []rune(latin1(t, strings.Repeat("a", tc.size)))
		quoted, _ := json.Marshal(string(packed[:len(packed)-tc.cut]))
		events := make([]string, 20)
		for i := range events {
			events[i] = fmt.Sprintf(`{"uuid":"%d","event":"$snapshot","properties":{"$lib":"web","$session_id":"s","$snapshot_data":[{"type":2,"cv":"2024-10","data":%s}]}}`, i, quoted)
		}
		n := allocated(func() {
			tt.body(classReplay, testNow, `{"api_key":"phc_test","batch":[`+strings.Join(events, ",")+`]}`)
		})
		if n > 400<<20 || tt.drops["replay_too_large"]+tt.drops["replay_malformed"] != len(events) {
			t.Errorf("%s: %d MiB allocated, drops %v", name, n>>20, tt.drops)
		}
	}
}

// Braces in the text of a log are not objects.
func TestLogTextIsNotCounted(t *testing.T) {
	text, _ := json.Marshal(strings.Repeat(`{"a":"\\"},`, 2000))
	record := `{"timeUnixNano":"1794281369224000000","body":{"stringValue":` + string(text) + `},"attributes":[{"key":"sessionId","value":{"stringValue":"` + sid + `"}}]}`
	body := `{"resourceLogs":[{"resource":{"attributes":[{"key":"telemetry.sdk.name","value":{"stringValue":"web"}}]},"scopeLogs":[{"logRecords":[` +
		strings.TrimSuffix(strings.Repeat(record+",", 150), ",") + `]}]}]}`
	if n := strings.Count(body, "{"); n <= maxLogObjects {
		t.Fatalf("only %d braces", n)
	}
	tt := newTestTranslator(t)
	if recs := tt.body(classLogs, testNow, body); len(recs) != 151 {
		t.Errorf("%d records, drops %v", len(recs), tt.drops)
	}
}

func TestStateHoldsNoLongStrings(t *testing.T) {
	tt := newTestTranslator(t)
	long := strings.Repeat("x", 256<<10)
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	for i := range 20 {
		tt.body(classEvents, testNow, fmt.Sprintf(`{"api_key":"phc_test","batch":[{"event":"$screen","distinct_id":"d%d%s","properties":{"$lib":"posthog-ios","$session_id":"s%d%s","$screen_name":"n%s"}}]}`, i, long, i, long, long))
		tt.body(classReplay, testNow, fmt.Sprintf(`{"api_key":"phc_test","batch":[{"event":"$snapshot","distinct_id":"d%d%s","properties":{"$lib":"web","$session_id":"s%d%s","$window_id":"w%s","$snapshot_data":[{"type":2}]}}]}`, i, long, i, long, long))
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	if held := int64(after.HeapAlloc) - int64(before.HeapAlloc); held > 2<<20 {
		t.Errorf("20 sessions hold %d KiB", held>>10)
	}
	if n := tt.sessions.lru.Len(); n != 20 {
		t.Errorf("%d sessions", n)
	}
	runtime.KeepAlive(tt)
}

// A device whose clock is wrong, or an attacker, can name a session of the far
// future; forgetting it must not make every later session look like an old one.
func TestFutureSessionIDDoesNotMoveKnownSince(t *testing.T) {
	tt := newTestTranslator(t)
	id := func(at time.Time) string {
		return fmt.Sprintf("%012x7f3c86a156e08bd74251", at.UnixMilli())
	}
	first := func(at time.Time, session string) any {
		recs := chunksOnly(tt.body(classReplay, at, snapshotBody("u"+session, session, "w", []any{map[string]any{"type": 2, "timestamp": at.UnixMilli()}})))
		if len(recs) != 1 {
			t.Fatalf("%d chunks, drops %v", len(recs), tt.drops)
		}
		return recs[0].Attributes().AsRaw()["ouo.replay.sequence"]
	}
	first(testNow, id(testNow.AddDate(50, 0, 0)))
	for _, later := range []time.Duration{5 * time.Hour, 29 * time.Hour} {
		at := testNow.Add(later)
		if seq := first(at, id(at.Add(-time.Second))); seq != int64(0) {
			t.Errorf("%v later a new recording starts at %v", later, seq)
		}
	}
}

// FuzzScanner holds the scanner against encoding/json.
func FuzzScanner(f *testing.F) {
	f.Add(`{"a":1,"a":[2,{"b":"]}"}],"\u0061b\"":null, "c" : -1.5e3 ,"d":""}`)
	f.Add(`[{"a":"\\"},[],{},"x",true, 7 ]`)
	f.Add(`{"a":"\"`)
	f.Fuzz(func(t *testing.T, text string) {
		// The stream may be anything; it must end, and agree on what is whole.
		s := newStream(iotest.OneByteReader(strings.NewReader(text)))
		whole := s.skip()
		if !json.Valid([]byte(text)) {
			_, _ = bodyToken(newStream(strings.NewReader(text)))
			return
		}
		if !whole || s.space() != 0 {
			t.Fatal("did not skip the whole value")
		}
		var list []json.RawMessage
		if json.Unmarshal([]byte(text), &list) == nil && len(list) < 100 {
			if got := items([]byte(text), 100); !slices.EqualFunc(got, list, sameJSON) {
				t.Errorf("items: %s", got)
			}
		}
		var object map[string]json.RawMessage
		if json.Unmarshal([]byte(text), &object) == nil && object != nil && len(text) < maxScannedText {
			if got, ok := fields([]byte(text)); !ok || !maps.EqualFunc(got, object, sameJSON) {
				t.Errorf("fields: %s", got)
			}
		}
	})
}

func sameJSON(a, b json.RawMessage) bool { return bytes.Equal(bytes.TrimSpace(a), bytes.TrimSpace(b)) }

func FuzzParseChain(f *testing.F) {
	f.Add(`button.hover:flex:attr__id="buy"nth-child="1"nth-of-type="2"text="a \"b\"";div:nth-of-type="1"`)
	f.Add(`a:attr__@click.prevent="x"attr__x-on:click="y";b`)
	f.Add("a" + strings.Repeat(":attr_", 100))
	f.Fuzz(func(t *testing.T, s string) {
		began := time.Now()
		els := parseChain(s)
		if len(els) > maxElements || time.Since(began) > time.Second {
			t.Fatalf("%d elements in %v", len(els), time.Since(began))
		}
	})
}
