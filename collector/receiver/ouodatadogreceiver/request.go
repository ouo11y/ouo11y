package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"errors"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
)

// target is what a request asks the Datadog intake for: its own path and query
// (mobile SDKs, the browser's `proxy` function), or those in ddforward (the
// browser's `proxy` string).
type target struct {
	path     string // as sent, still escaped
	rawQuery string
	track    string // last path segment of /api/v2/<track>, "other" for anything else
	token    string // the client token
}

// intakePathRe is every path an SDK asks for (/api/v2/rum, /api/v2/profile,
// /api/v0.2/stats ...). A target outside of it is refused, so the bridge reaches
// nothing but the intake API of the host in its configuration.
var intakePathRe = regexp.MustCompile(`^/api/v[0-9.]{1,8}/[A-Za-z0-9._/-]{1,128}$`)

var (
	errTarget = errors.New("not a Datadog intake path")
	// tracks are the ones with their own label in the metrics.
	tracks = map[string]bool{"rum": true, "logs": true, "replay": true, "spans": true, "profile": true, "exposures": true, "flagevaluation": true, "debugger": true, "stats": true}
)

// parseTarget reads the target of a request. The host is never the client's to
// choose: ddforward holds a path, and one with a host in it is refused.
func parseTarget(req *http.Request) (t target, err error) {
	t.path, t.rawQuery = req.URL.EscapedPath(), req.URL.RawQuery
	if fwd, ok := rawParam(t.rawQuery, "ddforward"); ok {
		if _, sub := rawParam(t.rawQuery, "ddforwardSubdomain"); sub {
			return t, errTarget // another host than the intake: the profiling quota check (spec section 3.2)
		}
		// PathUnescape undoes encodeURIComponent; a "+" stays one.
		if fwd, err = url.PathUnescape(fwd); err != nil {
			return t, errTarget
		}
		t.path, t.rawQuery, _ = strings.Cut(fwd, "?")
	}
	if !intakePathRe.MatchString(t.path) || path.Clean(t.path) != t.path || !plainQuery(t.rawQuery) {
		return t, errTarget
	}
	if t.track = path.Base(t.path); !tracks[t.track] {
		t.track = "other"
	}
	token, _ := rawParam(t.rawQuery, "dd-api-key")
	t.token = firstString(req.Header.Get("DD-API-KEY"), token)
	return t, nil
}

// plainQuery reports whether q can be sent as it is: printable ASCII without a
// space or a fragment.
func plainQuery(q string) bool {
	for i := range len(q) {
		if c := q[i]; c <= ' ' || c >= 0x7f || c == '#' {
			return false
		}
	}
	return true
}

// rawParam returns the first value of k in a raw query, undecoded.
func rawParam(rawQuery, k string) (v string, ok bool) {
	for p := range strings.SplitSeq(rawQuery, "&") {
		if v, ok := strings.CutPrefix(p, k+"="); ok {
			return v, true
		}
	}
	return "", false
}
