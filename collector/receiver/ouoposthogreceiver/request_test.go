package ouoposthogreceiver

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func gz(t testing.TB, s string) []byte {
	t.Helper()
	var b bytes.Buffer
	zw := gzip.NewWriter(&b)
	_, _ = zw.Write([]byte(s))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestClassify(t *testing.T) {
	for path, want := range map[string]class{
		"/e/": classEvents, "/e": classEvents, "/i/v0/e/": classEvents, "/batch": classEvents, "/batch/": classEvents,
		"/capture/": classEvents, "/track/": classEvents, "/engage/": classEvents, "/i/v1/analytics/events": classEvents,
		"/s/": classReplay, "/s": classReplay, "/i/v0/s/": classReplay, "/i/v1/logs": classLogs,
		"/static/array.js": classAssets, "/array/phc_a/config.js": classAssets,
		"/flags/": classOther, "/decide/": classOther, "/api/surveys/": classOther, "/i/v1/ai/events": classOther,
		"/i/v0/ai/batch": classOther, "/": classOther, "/e/x": classOther, "/static": classOther,
	} {
		if got := classify(path); got != want {
			t.Errorf("classify(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestRequestToken(t *testing.T) {
	const limit = 1 << 20
	form := func(s string) string {
		return "data=" + url.QueryEscape(base64.StdEncoding.EncodeToString([]byte(s)))
	}
	for name, tc := range map[string]struct {
		target, bearer, encoding string
		body                     []byte
		want                     string
	}{
		"path":                        {target: "/array/phc_p/config.js?token=phc_q", want: "phc_p"},
		"query token":                 {target: "/i/v1/logs?token=phc_q&api_key=phc_k", body: []byte(`{}`), want: "phc_q"},
		"query api_key":               {target: "/flags?api_key=phc_k", body: []byte(`{"token":"phc_b"}`), want: "phc_k"},
		"bearer on V1":                {target: "/i/v1/analytics/events", bearer: "Bearer phc_h", body: gz(t, `{"batch":[{"properties":{"token":"push"}}]}`), encoding: "gzip", want: "phc_h"},
		"bearer on V1 ai":             {target: "/i/v1/ai/events", bearer: "bearer phc_h", want: "phc_h"},
		"bearer elsewhere is ignored": {target: "/flags/", bearer: "Bearer phx_secret", body: []byte(`{"token":"phc_b"}`), want: "phc_b"},
		"api_key before token":        {target: "/e/", body: []byte(`{"token":"phc_t","api_key":"phc_k"}`), want: "phc_k"},
		"token":                       {target: "/flags/", body: []byte(`{"distinct_id":"x","token":"phc_t"}`), want: "phc_t"},
		"api_key after the batch":     {target: "/batch", body: []byte(`{"batch":[{"api_key":"phc_e","x":[1,{"a":2}]},{"event":"b"}],"sent_at":"x","api_key":"phc_k"}`), want: "phc_k"},
		"batch element api_key":       {target: "/batch", body: []byte(`{"batch":[{"token":"phc_t","api_key":"phc_e"},{}]}`), want: "phc_e"},
		"batch element properties":    {target: "/batch", body: []byte(`{"batch":[{"properties":{"token":"phc_pt"}}]}`), want: "phc_pt"},
		"array api_key":               {target: "/s/", body: []byte(`[{"properties":{"token":"phc_pt"},"token":"phc_t","api_key":"phc_e"}]`), want: "phc_e"},
		"array token":                 {target: "/s/", body: []byte(`[{"properties":{"token":"phc_pt"},"token":"phc_t"}]`), want: "phc_t"},
		"array properties":            {target: "/s/", body: []byte(`[{"uuid":"u","properties":{"$snapshot_data":[{"a":1}],"token":"phc_pt"}}]`), want: "phc_pt"},
		"single event":                {target: "/e/", body: []byte(`{"event":"a","properties":{"token":"phc_pt"}}`), want: "phc_pt"},
		"gzip by magic bytes":         {target: "/e/", body: gz(t, `{"api_key":"phc_k"}`), want: "phc_k"},
		"gzip by query":               {target: "/e/?compression=gzip-js", body: gz(t, `{"api_key":"phc_k"}`), want: "phc_k"},
		"gzip by header":              {target: "/batch", encoding: "gzip", body: gz(t, `{"api_key":"phc_k"}`), want: "phc_k"},
		"base64 form":                 {target: "/e/?compression=base64", body: []byte(form(`{"api_key":"phc_k"}`)), want: "phc_k"},
		"json form":                   {target: "/e/", body: []byte("data=" + url.QueryEscape(`{"api_key":"phc_k"}`)), want: "phc_k"},
		"cut gzip still has it":       {target: "/e/", body: gz(t, `{"api_key":"phc_k","batch":["`+strings.Repeat("x", 4096)+`"]}`)[:60], want: "phc_k"},
		"lz64":                        {target: "/e/?compression=lz64", body: []byte(form(`{"api_key":"phc_k"}`))},
		"unknown encoding":            {target: "/e/", encoding: "br", body: []byte(`{"api_key":"phc_k"}`)},
		"no token":                    {target: "/e/", body: []byte(`{"batch":[]}`)},
		"not JSON":                    {target: "/e/", body: []byte(`<html>`)},
		"empty":                       {target: "/e/"},
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, tc.target, nil)
			if tc.bearer != "" {
				req.Header.Set("Authorization", tc.bearer)
			}
			if tc.encoding != "" {
				req.Header.Set("Content-Encoding", tc.encoding)
			}
			if got, _ := requestToken(req, tc.body, limit); got != tc.want {
				t.Errorf("token = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestReadBody(t *testing.T) {
	const text = `{"api_key":"phc_k","batch":[{"event":"ü + / ="}]}`
	b64 := base64.StdEncoding.EncodeToString([]byte(text))
	for name, tc := range map[string]struct {
		body     []byte
		query    string
		encoding string
		limit    int64
		err      error
	}{
		"plain":             {body: []byte(text)},
		"gzip, magic":       {body: gz(t, text)},
		"gzip, query":       {body: gz(t, text), query: "compression=gzip-js"},
		"gzip, header":      {body: gz(t, text), encoding: "gzip"},
		"form escaped":      {body: []byte("data=" + url.QueryEscape(b64)), query: "compression=base64"},
		"form not escaped":  {body: []byte("data=" + b64), query: "compression=base64"},
		"bare base64":       {body: []byte(b64), query: "compression=base64"},
		"lz64":              {body: []byte("data=" + b64), query: "compression=lz64", err: errEncoding},
		"br":                {body: []byte(text), encoding: "br", err: errEncoding},
		"cut gzip":          {body: gz(t, text)[:30], err: errEncoding},
		"over the limit":    {body: []byte(text), limit: 10, err: errTooLarge},
		"gzip bomb":         {body: gz(t, strings.Repeat(" ", 1<<20)), err: errEncoding},
		"at 20 times or so": {body: gz(t, text), limit: int64(len(text))},
	} {
		t.Run(name, func(t *testing.T) {
			q, _ := url.ParseQuery(tc.query)
			if tc.limit == 0 {
				tc.limit = 4 << 20
			}
			got, err := readBody(tc.body, q, tc.encoding, tc.limit)
			if !errors.Is(err, tc.err) {
				t.Fatalf("err = %v, want %v", err, tc.err)
			}
			if tc.err == nil && string(got) != text {
				t.Errorf("got %q", got)
			}
		})
	}
}

// FuzzBody checks that no body can break the decoder, the token search or the
// translator, nor get past the limits.
func FuzzBody(f *testing.F) {
	f.Add([]byte(`{"api_key":"phc_k","batch":[{"event":"a","properties":{"$lib":"web"}}]}`), "", "")
	f.Add([]byte(`[{"event":"$snapshot","properties":{"$lib":"web","$session_id":"s","$snapshot_data":[{"type":2,"cv":"2024-10","data":"\u001f\u008b"}]}}]`), "", "")
	f.Add([]byte(`{"event":"$autocapture","properties":{"$lib":"posthog-ios","$elements_chain":"a:b=\"c\\\"\";;:x"}}`), "", "")
	f.Add([]byte(`{"event":"$exception","properties":{"$lib":"web","$exception_list":[{"mechanism":1}]}}`), "", "")
	f.Add([]byte("data=eyJhIjoxfQ"), "base64", "")
	f.Add(gz(f, `{"resourceLogs":[{"scopeLogs":[{"logRecords":[{}]}]}]}`), "", "gzip")
	const limit = 1 << 16
	f.Fuzz(func(t *testing.T, body []byte, compression, encoding string) {
		q := url.Values{"compression": {compression}}
		out, err := readBody(body, q, encoding, limit)
		if err == nil && (len(out) > limit || len(out) > maxInflation*len(body)) {
			t.Fatalf("%d bytes decoded from %d", len(out), len(body))
		}
		req := httptest.NewRequest(http.MethodPost, "/e/", nil)
		req.Header.Set("Content-Encoding", encoding)
		req.URL.RawQuery = q.Encode()
		_, _ = requestToken(req, body, limit)
		for _, c := range []class{classEvents, classReplay, classLogs} {
			tr := newTestTranslator(t)
			tr.translate(job{project: testProject(), class: c, body: body, query: q, encoding: encoding, receivedAt: testNow})
		}
	})
}
