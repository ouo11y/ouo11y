package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"strings"

	"go.opentelemetry.io/collector/pdata/plog"
)

const maxLogBytes = 64 << 10 // of a message; Loki takes 256 KiB

// ddLog is a log event beyond what it shares with RUM events. The mobile SDKs
// write some objects as dotted names ("view.id").
type ddLog struct {
	Message       str      `json:"message"`
	Status        str      `json:"status"`
	Origin        str      `json:"origin"`
	SessionID     str      `json:"session_id"`
	ApplicationID str      `json:"application_id"`
	ViewID        str      `json:"view.id"`
	ViewURL       str      `json:"view.url"`
	UserID        str      `json:"usr.id"`
	DateText      str      `json:"date"` // RFC 3339 from the mobile SDKs
	Error         ddLogErr `json:"error"`
	ErrorKind     str      `json:"error.kind"`
	ErrorMessage  str      `json:"error.message"`
	ErrorStack    str      `json:"error.stack"`
	Logger        struct {
		Name str `json:"name"`
	} `json:"logger"`
	LoggerName str `json:"logger.name"`
}

type ddLogErr struct {
	Kind    str `json:"kind"`
	Message str `json:"message"`
	Stack   str `json:"stack"`
}

var logSeverity = map[string]plog.SeverityNumber{
	"debug": plog.SeverityNumberDebug, "ok": plog.SeverityNumberInfo, "info": plog.SeverityNumberInfo, "notice": plog.SeverityNumberInfo2,
	"warn": plog.SeverityNumberWarn, "warning": plog.SeverityNumberWarn, "error": plog.SeverityNumberError,
	"critical": plog.SeverityNumberFatal, "alert": plog.SeverityNumberFatal, "emergency": plog.SeverityNumberFatal, "emerg": plog.SeverityNumberFatal,
}

func (t *translator) logs(j job, body []byte, out *output) error {
	if t.sessions.duplicate(j.project, "logs", body) {
		return errDuplicate
	}
	lines, err := t.lines(j.project, body)
	if err != nil {
		return err
	}
	for _, line := range lines {
		t.count(j.project, "log", t.log(j, line, out))
	}
	return nil
}

func (t *translator) log(j job, line []byte, out *output) bool {
	raw := line
	line = exactKeys(raw)
	var l ddLog
	if decode(line, &l) != nil {
		t.drop(j.project, "malformed")
		return false
	}
	r := t.record(j, line, nil, out)
	if r == nil {
		return false
	}
	if r.sess == nil {
		if r.sess = t.sessions.get(j.project, string(l.SessionID), j.receivedAt); r.sess != nil {
			r.at = r.clock(r.ev.Date)
		}
	}
	if at := parseTime(string(l.DateText)); epoch(r.ev.Date).IsZero() && !at.IsZero() {
		ms := float64(at.UnixMicro()) / 1000
		r.at = r.clock(&ms)
	}
	r.viewID = firstString(r.viewID, hexID(string(l.ViewID)))
	r.user = firstString(r.user, truncate(string(l.UserID), maxNameBytes))
	if r.sess != nil && r.screen == "" && !r.web() {
		if v := r.sess.views[r.viewID]; v != nil {
			r.screen = v.about.screen
		}
	}
	name := "log"
	if l.Origin == "console" {
		name = "console"
	}
	sev, ok := logSeverity[strings.ToLower(string(l.Status))]
	if !ok {
		sev = plog.SeverityNumberInfo
	}
	msg := truncate(string(l.Message), maxLogBytes)
	stack := frameLines(string(firstOf(l.Error.Stack, l.ErrorStack)))
	if l.Origin == "network" {
		stack = "" // the text of the server's answer
	}
	lr := r.emit(name, sev)
	lr.Body().SetStr(msg)
	a := lr.Attributes()
	putStr(a, "ouo.datadog.log.origin", truncate(string(l.Origin), maxNameBytes))
	putStr(a, "ouo.datadog.log.logger", truncate(string(firstOf(l.Logger.Name, l.LoggerName)), maxNameBytes))
	putStr(a, "exception.type", truncate(string(firstOf(l.Error.Kind, l.ErrorKind)), maxNameBytes))
	putStr(a, "exception.message", truncate(string(firstOf(l.Error.Message, l.ErrorMessage)), maxAttrBytes))
	putStr(a, "exception.stacktrace", stack)
	if j.project.copyContext() {
		putScalars(a, contextPrefix, raw, knownLogField)
	}
	return true
}

func firstOf(vs ...str) str {
	for _, v := range vs {
		if v != "" {
			return v
		}
	}
	return ""
}

// knownLogField reports the fields of the SDK in a log event; the app's own
// attributes lie beside them.
func knownLogField(k string) bool {
	switch first, _, _ := strings.Cut(k, "."); first {
	case "date", "message", "status", "origin", "service", "version", "build_version", "build_id", "variant", "ddtags", "source", "session_id", "application_id",
		"session", "application", "view", "usr", "account", "user_action", "tab", "error", "http", "logger", "_dd", "network", "os", "device", "connectivity", "dd":
		return true
	}
	return false
}
