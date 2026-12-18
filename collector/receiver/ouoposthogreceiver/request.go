package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// class sorts requests by path (spec section 2).
type class string

const (
	classEvents class = "events" // translated: analytics, any generation of the API
	classReplay class = "replay" // translated
	classLogs   class = "logs"   // translated
	classAssets class = "assets"
	classOther  class = "other"
)

func (c class) capture() bool { return c == classEvents || c == classReplay || c == classLogs }

// pathEventsV1 is "capture V1", what the mobile SDKs use from 4.0 (React
// Native from 5.0) on: the token is in the Authorization header and the answer
// names a result per event.
const pathEventsV1 = "/i/v1/analytics/events"

var capturePaths = map[string]class{
	"/e": classEvents, "/i/v0/e": classEvents, "/batch": classEvents, "/capture": classEvents,
	"/track": classEvents, "/engage": classEvents, pathEventsV1: classEvents,
	"/s": classReplay, "/i/v0/s": classReplay,
	"/i/v1/logs": classLogs,
}

func classify(path string) class {
	if c, ok := capturePaths[strings.TrimSuffix(path, "/")]; ok {
		return c
	}
	if strings.HasPrefix(path, "/static/") || strings.HasPrefix(path, "/array/") {
		return classAssets
	}
	return classOther
}

// requestToken finds the project token (spec section 2.1), the first hit of:
// the path, the query, the Authorization header of a V1 path, the body.
func requestToken(req *http.Request, body []byte, limit int64) string {
	if rest, ok := strings.CutPrefix(req.URL.Path, "/array/"); ok {
		token, _, _ := strings.Cut(rest, "/")
		return token
	}
	q := req.URL.Query()
	for _, k := range []string{"token", "api_key"} {
		if t := q.Get(k); t != "" {
			return t
		}
	}
	if strings.HasPrefix(req.URL.Path, "/i/v1/") {
		if scheme, t, ok := strings.Cut(req.Header.Get("Authorization"), " "); ok && strings.EqualFold(scheme, "Bearer") {
			return strings.TrimSpace(t)
		}
	}
	if len(body) == 0 {
		return ""
	}
	rd, err := decodeBody(body, q, req.Header.Get("Content-Encoding"))
	if err != nil {
		return ""
	}
	// Read as a stream: a body over the limit, or cut short, still names its
	// project when the token comes before the cut.
	return bodyToken(json.NewDecoder(io.LimitReader(rd, limit)))
}

// bodyToken applies rule 3 of spec section 2.1: the top level's api_key, then
// its token; else the first event's api_key, token, properties.token.
func bodyToken(dec *json.Decoder) string {
	switch t, _ := dec.Token(); t {
	case json.Delim('{'):
		return objectToken(dec, true)
	case json.Delim('['):
		return firstElementToken(dec)
	}
	return ""
}

func firstElementToken(dec *json.Decoder) string {
	if dec.More() {
		if t, _ := dec.Token(); t == json.Delim('{') {
			return objectToken(dec, false)
		}
	}
	return ""
}

// objectToken reads the rest of an object whose '{' was consumed. Only the top
// level stops at its api_key: inside an event the decoder must reach the end
// of the object, because the batch goes on after it.
func objectToken(dec *json.Decoder, top bool) string {
	var apiKey, token, inner string
	for dec.More() {
		k, err := dec.Token()
		if err != nil {
			break
		}
		switch k {
		case "api_key", "token":
			var s flexString
			if dec.Decode(&s) != nil {
				break
			}
			if k == "token" {
				token = string(s)
			} else if apiKey = string(s); top && apiKey != "" {
				return apiKey
			}
			continue
		case "properties":
			var p struct {
				Token flexString `json:"token"`
			}
			if dec.Decode(&p) == nil {
				inner = string(p.Token)
				continue
			}
		case "batch":
			if t, _ := dec.Token(); t == json.Delim('[') {
				inner = firstElementToken(dec)
				for dec.More() { // the other events, one at a time
					var skip json.RawMessage
					if dec.Decode(&skip) != nil {
						return firstString(apiKey, token, inner)
					}
				}
				_, _ = dec.Token() // ']'
				continue
			}
		default:
			var skip json.RawMessage
			if dec.Decode(&skip) == nil {
				continue
			}
		}
		break
	}
	_, _ = dec.Token() // '}'
	return firstString(apiKey, token, inner)
}

// maxInflation is PostHog's own gzip-bomb rule: a body may not decode to more
// than 20 times its wire size.
const maxInflation = 20

var (
	errEncoding = errors.New("encoding the bridge does not decode")
	errTooLarge = errors.New("decoded body over max_translate_bytes")
)

// decodeBody returns the JSON text of a capture body (spec section 2.1). Gzip
// is recognised by its magic bytes whatever the hints say, because posthog-js
// sends it as text/plain without a hint.
func decodeBody(body []byte, query url.Values, contentEncoding string) (*bufio.Reader, error) {
	var rd *bufio.Reader
	if bytes.HasPrefix(body, []byte{0x1f, 0x8b}) {
		zr, err := gzip.NewReader(bytes.NewReader(body))
		if err != nil {
			return nil, errEncoding
		}
		rd = bufio.NewReader(zr)
	} else {
		switch strings.ToLower(firstString(query.Get("compression"), contentEncoding)) {
		case "", "none", "identity", "gzip", "gzip-js", "base64":
		default:
			return nil, errEncoding
		}
		rd = bufio.NewReader(bytes.NewReader(body))
	}
	if head, _ := rd.Peek(5); string(head) == "data=" {
		form, err := io.ReadAll(io.LimitReader(rd, maxInflation*int64(len(body))))
		if err != nil {
			return nil, errEncoding
		}
		q, _ := url.ParseQuery(string(form))
		rd = bufio.NewReader(strings.NewReader(q.Get("data")))
	}
	if head, _ := rd.Peek(1); len(head) == 1 && isBase64(head[0]) {
		// JSON starts with '{', '[' or a space: anything else is base64. A '+'
		// that was not escaped in the form arrives as a space.
		text, err := io.ReadAll(io.LimitReader(rd, maxInflation*int64(len(body))))
		if err != nil {
			return nil, errEncoding
		}
		s := strings.TrimRight(strings.NewReplacer(" ", "+", "-", "+", "_", "/").Replace(strings.TrimSpace(string(text))), "=")
		return bufio.NewReader(base64.NewDecoder(base64.RawStdEncoding, strings.NewReader(s))), nil
	}
	return rd, nil
}

func isBase64(c byte) bool {
	return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '+' || c == '/'
}

// readBody decodes a capture body completely, within both limits.
func readBody(body []byte, query url.Values, contentEncoding string, limit int64) ([]byte, error) {
	rd, err := decodeBody(body, query, contentEncoding)
	if err != nil {
		return nil, err
	}
	over := errTooLarge
	if bomb := maxInflation * int64(len(body)); bomb < limit {
		limit, over = bomb, errEncoding
	}
	out, err := io.ReadAll(io.LimitReader(rd, limit+1))
	if err != nil {
		return nil, errEncoding
	}
	if int64(len(out)) > limit {
		return nil, over
	}
	return out, nil
}

// upstreamAnswer is what the bridge reads from PostHog's answer to a capture
// request it accepted. An answer that cannot be read accepts everything.
type upstreamAnswer struct {
	QuotaLimited []string `json:"quota_limited"`
	// Results has one entry per event of a V1 request: ok, drop or retry.
	Results map[string]struct {
		Result string `json:"result"`
	} `json:"results"`
}

// parseAnswer reads a copy of the answer's body; the SDK may have asked for gzip.
func parseAnswer(b []byte) (a upstreamAnswer) {
	if bytes.HasPrefix(b, []byte{0x1f, 0x8b}) {
		if zr, err := gzip.NewReader(bytes.NewReader(b)); err == nil {
			b, _ = io.ReadAll(io.LimitReader(zr, maxInflation*maxAnswerBytes))
		}
	}
	if json.Unmarshal(b, &a) != nil {
		return upstreamAnswer{}
	}
	return a
}

// answerLocally is `upstream: none` (spec section 3.3): the bridge answers as
// PostHog would. It returns the status it sent.
func answerLocally(w http.ResponseWriter, req *http.Request, p *project, c class, token string) (status int) {
	h := w.Header()
	if origin := req.Header.Get("Origin"); origin != "" {
		h.Set("Access-Control-Allow-Origin", origin)
		h.Set("Access-Control-Allow-Credentials", "true")
		h.Add("Vary", "Origin")
	}
	reply := func(contentType string, body []byte) int {
		h.Set("Content-Type", contentType)
		_, _ = w.Write(body)
		return http.StatusOK
	}
	path := strings.TrimSuffix(req.URL.Path, "/")
	switch {
	case req.Method == http.MethodOptions:
		h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if hs := req.Header.Get("Access-Control-Request-Headers"); hs != "" {
			h.Set("Access-Control-Allow-Headers", hs)
		}
		w.WriteHeader(http.StatusNoContent)
		return http.StatusNoContent
	case c.capture() && req.URL.Query().Get("beacon") == "1":
		w.WriteHeader(http.StatusNoContent)
		return http.StatusNoContent
	case path == pathEventsV1:
		// Events missing from results count as delivered; without the key the
		// SDK drops the batch.
		return reply("application/json", []byte(`{"results":{}}`))
	case c.capture():
		return reply("application/json", []byte(`{"status":"Ok"}`))
	case path == "/flags" || path == "/decide":
		// One body for every version: v2 clients read flags, older ones the rest.
		return reply("application/json", []byte(`{"flags":{},"featureFlags":{},"featureFlagPayloads":{},"errorsWhileComputingFlags":false}`))
	case path == "/array/"+token+"/config":
		return reply("application/json", remoteConfig(p, token))
	case path == "/array/"+token+"/config.js":
		key, _ := json.Marshal(token)
		js := "(function(){window._POSTHOG_REMOTE_CONFIG=window._POSTHOG_REMOTE_CONFIG||{};window._POSTHOG_REMOTE_CONFIG[" +
			string(key) + "]={config:" + string(remoteConfig(p, token)) + ",siteApps:[]}})();"
		return reply("application/javascript", []byte(js))
	}
	http.Error(w, "not found", http.StatusNotFound)
	return http.StatusNotFound
}

// remoteConfig is the smallest document that turns on what the bridge
// translates, with the row's remote_config keys on top. posthog-js waits for
// PostHog's word on autocapture: without autocapture_opt_out it sends no click.
func remoteConfig(p *project, token string) []byte {
	doc := map[string]any{
		"token":                 token,
		"supportedCompression":  []string{"gzip", "gzip-js"},
		"hasFeatureFlags":       false,
		"sessionRecording":      map[string]any{"endpoint": "/s/"},
		"autocapture_opt_out":   false,
		"elementsChainAsString": true,
		"captureDeadClicks":     true,
		"capturePerformance":    map[string]any{"web_vitals": true},
		"autocaptureExceptions": true,
		"errorTracking":         map[string]any{"autocaptureExceptions": true},
	}
	for k, v := range p.RemoteConfig {
		doc[k] = v
	}
	b, err := json.Marshal(doc)
	if err != nil { // a YAML value JSON cannot hold
		return []byte("{}")
	}
	return b
}

// flexString reads a JSON string or number; any other value is empty. SDK
// payloads are not ours to trust, and one odd field must not lose the event.
type flexString string

func (s *flexString) UnmarshalJSON(b []byte) error {
	*s = flexString(rawString(b))
	return nil
}

func rawString(b json.RawMessage) string {
	if len(b) == 0 {
		return ""
	}
	if b[0] == '"' {
		var v string
		_ = json.Unmarshal(b, &v)
		return v
	}
	if b[0] == '-' || b[0] >= '0' && b[0] <= '9' {
		return string(b)
	}
	return ""
}

func firstString(vs ...string) string {
	for _, v := range vs {
		if v != "" {
			return v
		}
	}
	return ""
}

// sentAt is the device's clock when it sent the request, zero when the
// transport does not say: the V1 header, else the query `_` (ms).
func sentAt(req *http.Request) time.Time {
	if t := req.Header.Get("PostHog-Request-Timestamp"); t != "" {
		return parseTime(t)
	}
	return parseTime(req.URL.Query().Get("_"))
}
