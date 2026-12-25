package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"go.opentelemetry.io/collector/pdata/pcommon"
)

const (
	maxNameBytes = 128
	maxAttrBytes = 1 << 10
	maxURLBytes  = 16 << 10
	maxAttrs     = 32
)

var (
	errTooLarge  = errors.New("too_large")
	errEncoding  = errors.New("encoding")
	errMalformed = errors.New("malformed")
)

// str is a string that also takes a number (ids are both) and is empty for
// anything else, so that one odd field does not lose an event.
type str string

func (s *str) UnmarshalJSON(b []byte) error {
	*s = ""
	if len(b) == 0 {
		return nil
	}
	switch c := b[0]; {
	case c == '"':
		var v string
		if err := json.Unmarshal(b, &v); err != nil {
			return err
		}
		*s = str(v)
	case c == '-' || c >= '0' && c <= '9':
		*s = str(b)
	}
	return nil
}

// decode reads b into v. A field of another type than v's is left out, as
// encoding/json does before it reports it.
func decode(b []byte, v any) error {
	err := json.Unmarshal(b, v)
	var typ *json.UnmarshalTypeError
	if errors.As(err, &typ) && typ.Field != "" {
		return nil
	}
	return err
}

// items returns up to n elements of a JSON array, nil when raw is none. Unlike a
// slice of structs it does not turn "[{},{},...]" into many times its size.
func items(raw []byte, n int) (out []json.RawMessage) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return nil
	}
	for len(out) < n && dec.More() {
		var v json.RawMessage
		if dec.Decode(&v) != nil {
			break
		}
		out = append(out, v)
	}
	return out
}

// exactKeys leaves out the members whose name is not written as the SDKs write
// theirs. In a log the app's own attributes lie beside the SDK's fields, and
// encoding/json would take the app's "Status" for the SDK's "status".
func exactKeys(line []byte) []byte {
	foreign := func(k string) bool {
		return strings.ContainsFunc(k, func(c rune) bool { return c >= 'A' && c <= 'Z' || c > unicode.MaxASCII })
	}
	out, found := []byte{'{'}, false
	members(line, func(k string, v json.RawMessage) bool {
		if foreign(k) {
			found = true
			return true
		}
		if len(out) > 1 {
			out = append(out, ',')
		}
		name, _ := json.Marshal(k)
		out = append(append(append(out, name...), ':'), v...)
		return true
	})
	if !found {
		return line
	}
	return append(out, '}')
}

// members calls f for each member of a JSON object until it returns false.
func members(raw []byte, f func(k string, v json.RawMessage) bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return
	}
	for dec.More() {
		k, err := dec.Token()
		var v json.RawMessage
		if err != nil || dec.Decode(&v) != nil {
			return
		}
		if name, ok := k.(string); !ok || !f(name, v) {
			return
		}
	}
}

// putScalars copies the scalar members of a JSON object, at most maxAttrs.
func putScalars(a pcommon.Map, prefix string, raw []byte, skip func(k string) bool) {
	n := 0
	members(raw, func(k string, v json.RawMessage) bool {
		if k == "" || skip != nil && skip(k) {
			return true
		}
		key := prefix + truncate(k, maxNameBytes)
		switch v[0] {
		case '"':
			var s string
			_ = json.Unmarshal(v, &s)
			a.PutStr(key, truncate(s, maxAttrBytes))
		case 't', 'f':
			a.PutBool(key, v[0] == 't')
		case '{', '[', 'n':
			return true
		default:
			if i, err := strconv.ParseInt(string(v), 10, 64); err == nil {
				a.PutInt(key, i)
			} else if f, err := strconv.ParseFloat(string(v), 64); err == nil {
				a.PutDouble(key, f)
			}
		}
		n++
		return n < maxAttrs
	})
}

// budget is what one request may still inflate, over all its compressed parts.
type budget int64

// inflate undoes gzip or zlib by the first bytes; other content is returned as
// it is. The SDKs name the encoding in a header or in the query, or not at all,
// and neither JSON nor a multipart boundary starts like a compressed stream.
// It reads the stream twice, first only to count: a body over the budget then
// costs no memory, and one within it exactly its size.
func (left *budget) inflate(b []byte) ([]byte, error) {
	size := int64(len(b))
	zr, err := decompressor(b)
	if zr != nil {
		size, err = io.Copy(io.Discard, io.LimitReader(zr, int64(*left)+1))
	}
	*left -= budget(size) // also what fails: it was as much work
	if *left < 0 {
		return nil, errTooLarge
	}
	if err != nil {
		return nil, errEncoding
	}
	if zr == nil {
		return b, nil
	}
	if zr, err = decompressor(b); err != nil {
		return nil, errEncoding
	}
	out := make([]byte, size)
	if _, err := io.ReadFull(zr, out); err != nil {
		return nil, errEncoding
	}
	return out, nil
}

// decompressor returns nil for a body that is not compressed.
func decompressor(b []byte) (io.Reader, error) {
	switch {
	case len(b) > 2 && b[0] == 0x1f && b[1] == 0x8b:
		zr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return nil, err
		}
		return zr, nil
	case len(b) > 2 && b[0]&0x0f == 8 && (int(b[0])<<8|int(b[1]))%31 == 0:
		return zlib.NewReader(bytes.NewReader(b))
	}
	return nil, nil
}

func putStr(a pcommon.Map, k, v string) {
	if v != "" {
		a.PutStr(k, v)
	}
}

// putMs writes a duration of Datadog's (nanoseconds) in milliseconds.
func putMs(a pcommon.Map, k string, ns *float64) {
	if ns != nil && *ns >= 0 {
		a.PutDouble(k, toMs(*ns))
	}
}

func toMs(ns float64) float64 { return math.Round(ns/1e3) / 1e3 }

func putNum(a pcommon.Map, k string, v *float64) {
	if v != nil {
		if *v == math.Trunc(*v) && math.Abs(*v) < 1<<53 {
			a.PutInt(k, int64(*v))
		} else {
			a.PutDouble(k, *v)
		}
	}
}

func firstString(vs ...string) string {
	for _, v := range vs {
		if v != "" {
			return v
		}
	}
	return ""
}

// truncate cuts s to n bytes without leaving half a character, and without
// keeping the rest of a long string in memory.
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(strings.Clone(s[:n]), "")
}

// hexID writes an id as ouo and Muninn want it: 32 lowercase hex characters. A
// UUID loses its dashes; anything else is hashed. The empty id stays empty.
func hexID(s string) string {
	if s == "" {
		return ""
	}
	h := strings.ToLower(strings.ReplaceAll(s, "-", ""))
	if b, err := hex.DecodeString(h); err == nil && len(b) == 16 {
		return h
	}
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}

var (
	urlUserRe   = regexp.MustCompile(`(?i)^([a-z][a-z\d+.-]*:)?//[^/@]*@`)
	urlInTextRe = regexp.MustCompile(`(?i)\b[a-z][a-z\d+.-]*://[^\s()<>"']+`)
	lineColRe   = regexp.MustCompile(`(?::\d+){1,2}$`)
)

// sanitizeURL applies the browser SDK's default rules (core/url.ts):
// credentials and query values become REDACTED, the fragment is dropped.
func sanitizeURL(s string) string {
	s, _, _ = strings.Cut(truncate(s, maxURLBytes), "#")
	s, query, hasQuery := strings.Cut(s, "?")
	s = urlUserRe.ReplaceAllString(s, "${1}//REDACTED:REDACTED@")
	if hasQuery {
		pairs := strings.Split(query, "&")
		for i, p := range pairs {
			if k, _, ok := strings.Cut(p, "="); ok {
				pairs[i] = k + "=REDACTED"
			}
		}
		s += "?" + strings.Join(pairs, "&")
	}
	return s
}

// sanitizeText sanitises every URL in a text and keeps a stack's :line:column.
func sanitizeText(s string) string {
	if !strings.Contains(s, "://") {
		return s
	}
	return urlInTextRe.ReplaceAllStringFunc(s, func(u string) string {
		pos := lineColRe.FindString(u)
		return sanitizeURL(strings.TrimSuffix(u, pos)) + pos
	})
}

// parseTime reads RFC 3339; zero when it is something else.
func parseTime(s string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, s)
	return t.UTC()
}
