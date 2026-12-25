package main

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
)

type capture struct {
	req  recordedRequest
	resp recordedResponse
}

func load(dir string) ([]capture, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []capture
	for _, e := range entries {
		b, err := os.ReadFile(filepath.Join(dir, e.Name(), "request.json"))
		if err != nil {
			continue // not a request folder
		}
		var c capture
		if err := json.Unmarshal(b, &c.req); err != nil {
			return nil, fmt.Errorf("%s: %w", e.Name(), err)
		}
		if b, err := os.ReadFile(filepath.Join(dir, e.Name(), "response.json")); err == nil {
			if err := json.Unmarshal(b, &c.resp); err != nil {
				return nil, fmt.Errorf("%s: %w", e.Name(), err)
			}
		}
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].req.Seq < out[j].req.Seq })
	return out, nil
}

// proxyHeaders are added or rewritten by a reverse proxy by design, and Date is
// set by every server; everything else must arrive unchanged.
var proxyHeaders = []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "Date"}

func diffHeaders(a, b map[string][]string) []string {
	names := map[string]bool{}
	for k := range a {
		names[k] = true
	}
	for k := range b {
		names[k] = true
	}
	var out []string
	for k := range names {
		if va, vb := strings.Join(a[k], ", "), strings.Join(b[k], ", "); va != vb && !slices.Contains(proxyHeaders, k) {
			out = append(out, fmt.Sprintf("%s: %q != %q", k, va, vb))
		}
	}
	sort.Strings(out)
	return out
}

// unreachable is the bridge's own answer when it cannot reach the upstream (spec section 3.3).
const unreachable = `{"errors":["upstream unreachable"]}`

func key(c capture) string {
	path, query := target(c.req.Path, c.req.RawQuery)
	return c.req.Method + " " + path + "?" + query + " " + c.req.BodySHA256
}

// compare checks that every request in A (what the SDK sent, seen before the
// bridge) reached B (what the upstream received) with the same method, path,
// query, headers and body bytes, and that the response A returned to the SDK is
// the one B answered. Exit 0 when everything matches, 1 when not, 2 on bad input.
func compare(args []string, w io.Writer) int {
	if len(args) != 2 {
		fmt.Fprintln(w, "usage: datadogtap compare <dir A: before bridge> <dir B: upstream>")
		return 2
	}
	a, err := load(args[0])
	if err == nil && len(a) == 0 {
		err = fmt.Errorf("no requests in %s", args[0])
	}
	if err != nil {
		fmt.Fprintln(w, err)
		return 2
	}
	b, err := load(args[1])
	if err != nil {
		fmt.Fprintln(w, err)
		return 2
	}
	byKey := map[string][]capture{}
	for _, c := range b {
		byKey[key(c)] = append(byKey[key(c)], c)
	}
	var problems, matched, dropped int
	for _, ca := range a {
		list := byKey[key(ca)]
		if len(list) == 0 {
			if ca.resp.Status == 0 || ca.resp.Status == http.StatusServiceUnavailable && ca.resp.Body == unreachable { // the SDK should send it again, which compare does not check
				dropped++
				continue
			}
			fmt.Fprintf(w, "MISSING  A#%d %s %s (%d B, sha256 %.12s…) never reached the upstream byte-identical\n", ca.req.Seq, ca.req.Method, ca.req.Path, ca.req.BodyLen, ca.req.BodySHA256)
			problems++
			continue
		}
		cb := list[0]
		byKey[key(ca)] = list[1:]
		matched++
		for _, d := range diffHeaders(framed(ca.req, cb.req), cb.req.Header) {
			fmt.Fprintf(w, "HEADER   A#%d vs B#%d %s\n", ca.req.Seq, cb.req.Seq, d)
			problems++
		}
		if ca.resp.Status != cb.resp.Status || ca.resp.BodySHA256 != cb.resp.BodySHA256 {
			fmt.Fprintf(w, "RESPONSE A#%d vs B#%d: SDK got %d %.200q, upstream answered %d %.200q\n", ca.req.Seq, cb.req.Seq, ca.resp.Status, ca.resp.Body, cb.resp.Status, cb.resp.Body)
			problems++
		}
		for _, d := range diffHeaders(ca.resp.Header, withLength(ca, cb)) {
			fmt.Fprintf(w, "RESPHDR  A#%d vs B#%d %s\n", ca.req.Seq, cb.req.Seq, d)
			problems++
		}
	}
	extra := 0
	for _, l := range byKey {
		extra += len(l)
	}
	fmt.Fprintf(w, "requests before bridge: %d, at upstream: %d, matched byte-identical: %d, dropped while upstream down: %d, extra at upstream: %d, problems: %d\n", len(a), len(b), matched, dropped, extra, problems)
	if problems > 0 || extra > 0 {
		return 1
	}
	return 0
}

// framed returns A's request headers, with the length of its body when the SDK
// sent it in chunks (dd-sdk-android does) and the bridge, which has it whole,
// with its length. That is framing between two hops, not content.
func framed(a, b recordedRequest) map[string][]string {
	length := []string{strconv.Itoa(a.BodyLen)}
	if a.Header["Content-Length"] != nil || !slices.Equal(b.Header["Content-Length"], length) {
		return a.Header
	}
	out := maps.Clone(a.Header)
	out["Content-Length"] = length
	return out
}

// withLength returns B's response headers with A's Content-Length when B
// recorded none: net/http adds it after the sink recorded its answer. A wrong
// length cannot hide here, the bodies are compared by hash.
func withLength(a, b capture) map[string][]string {
	if len(b.resp.Header["Content-Length"]) > 0 || len(a.resp.Header["Content-Length"]) == 0 {
		return b.resp.Header
	}
	out := map[string][]string{"Content-Length": a.resp.Header["Content-Length"]}
	for k, v := range b.resp.Header {
		out[k] = v
	}
	return out
}
