package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"strings"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
)

const maxLogMessage = 1 << 10

// sdkLogAttributes are what the PostHog SDKs put on a log record themselves;
// anything else is the app's.
var sdkLogAttributes = map[string]bool{
	"posthogDistinctId": true, "sessionId": true, "window.id": true, "sessionStartTimestamp": true,
	"lastActivityTimestamp": true, "url.full": true, "feature_flags": true, "log.source": true, "host": true,
	"screen.name": true, "app.state": true, "attributes_truncated": true,
}

// logs translates an OTLP/JSON export (spec section 7.8). Log records have no
// uuid, so a resent batch is not recognised.
func (t *translator) logs(j job, text []byte, out *output) {
	if countObjects(text) > maxLogObjects {
		t.drop(j.project, "too_many_events")
		return
	}
	ld, err := (&plog.JSONUnmarshaler{}).UnmarshalLogs(text)
	if err != nil {
		t.drop(j.project, "malformed")
		return
	}
	for _, rl := range ld.ResourceLogs().All() {
		ra := rl.Resource().Attributes()
		res := resource{
			lib: attrStr(ra, "telemetry.sdk.name"), libVersion: attrStr(ra, "telemetry.sdk.version"),
			appVersion: attrStr(ra, "service.version"), osName: osName(attrStr(ra, "os.name")), osVersion: attrStr(ra, "os.version"),
		}
		res.platform = libPlatform(res.lib)
		for _, sl := range rl.ScopeLogs().All() {
			for _, in := range sl.LogRecords().All() {
				t.count(j.project, "logs", res.platform != "")
				if res.platform == "" {
					t.drop(j.project, "lib")
					continue
				}
				t.log(j, in, res, out)
			}
		}
	}
}

// countObjects counts the objects in JSON text, not the braces in its strings.
func countObjects(text []byte) (n int) {
	quoted := false
	for i := 0; i < len(text); i++ {
		switch c := text[i]; {
		case c == '"':
			quoted = !quoted
		case c == '\\' && quoted:
			i++
		case c == '{' && !quoted:
			n++
		}
	}
	return n
}

func (t *translator) log(j job, in plog.LogRecord, res resource, out *output) {
	ia := in.Attributes()
	r := &record{
		t: t, out: out, res: res, at: j.receivedAt,
		distinct: attrStr(ia, "posthogDistinctId"), windowID: attrStr(ia, "window.id"), url: sanitizeURL(attrStr(ia, "url.full")),
	}
	if !j.sentAt.IsZero() {
		r.skew = j.receivedAt.Sub(j.sentAt)
	}
	if ts := firstTime(in.Timestamp(), in.ObservedTimestamp()); !ts.IsZero() {
		r.at = r.clock(ts)
	}
	r.sess = t.sessions.get(j.project.OuoProjectID, attrStr(ia, "sessionId"), r.distinct, j.receivedAt, r.skew)

	name := "log"
	if strings.HasPrefix(attrStr(ia, "log.source"), "console") {
		name = "console"
	}
	lr := r.emit(name, r.at, in.SeverityNumber())
	lr.SetSeverityText(in.SeverityText())
	in.Body().CopyTo(lr.Body())
	lr.SetTraceID(in.TraceID())
	lr.SetSpanID(in.SpanID())
	a := lr.Attributes()
	a.PutStr("message", truncate(in.Body().AsString(), maxLogMessage))
	putStr(a, "app.screen.name", attrStr(ia, "screen.name"))
	if !j.project.copyProperties() {
		return
	}
	n := 0
	for k, v := range ia.All() {
		if sdkLogAttributes[k] || strings.HasPrefix(k, "$") || n == maxProps {
			continue
		}
		switch v.Type() {
		case pcommon.ValueTypeStr:
			a.PutStr(propPrefix+truncate(k, maxNameBytes), truncate(v.Str(), maxPropBytes))
		case pcommon.ValueTypeInt, pcommon.ValueTypeDouble, pcommon.ValueTypeBool:
			v.CopyTo(a.PutEmpty(propPrefix + truncate(k, maxNameBytes)))
		default:
			continue
		}
		n++
	}
}

func attrStr(m pcommon.Map, k string) string {
	if v, ok := m.Get(k); ok {
		return v.AsString()
	}
	return ""
}

func firstTime(vs ...pcommon.Timestamp) time.Time {
	for _, v := range vs {
		if v != 0 {
			return v.AsTime()
		}
	}
	return time.Time{}
}
