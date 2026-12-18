package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"bytes"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"
)

// Bounds on what one request may make the bridge build. The SDKs stay far
// below all of them; without them a few bytes of `{},` become hundreds.
const (
	maxEvents         = 5000    // per body; SDK batches hold at most 100
	maxFields         = 10_000  // per object
	maxSnapshotEvents = 50_000  // per $snapshot
	maxLogObjects     = 200_000 // JSON objects in a log export, about 5 000 records
	maxElements       = 500     // of a click
	maxExceptions     = 32
	maxFrames         = 1000
	maxScannedText    = 4 << 10 // an object key or a token; a longer one reads as empty
)

// scanner walks JSON and builds nothing on the way: what is skipped costs no
// memory, however large. It reads a stream (newStream) or text in memory, whose
// values it can then return without copying. It is lenient about commas; text
// that must be valid JSON is checked with json.Valid.
type scanner struct {
	buf []byte
	pos int
	rd  io.Reader // nil: buf is all there is
}

func newStream(rd io.Reader) *scanner { return &scanner{buf: make([]byte, 0, 4<<10), rd: rd} }

// peek returns the next byte, 0 at the end: JSON has no NUL byte.
func (s *scanner) peek() byte {
	for s.pos == len(s.buf) {
		if s.rd == nil {
			return 0
		}
		n, err := s.rd.Read(s.buf[:cap(s.buf)])
		s.buf, s.pos = s.buf[:n], 0
		if err != nil {
			s.rd = nil
		}
	}
	return s.buf[s.pos]
}

// space skips white space and returns the byte after it, as peek does.
func (s *scanner) space() byte {
	for {
		c := s.peek()
		if c != ' ' && c != '\n' && c != '\r' && c != '\t' {
			return c
		}
		s.pos++
	}
}

// text reads the string that starts here. ok is false when the input ends in it.
func (s *scanner) text() (v string, ok bool) {
	raw := make([]byte, 0, 64)
	s.pos++ // the quote
	for escaped := false; ; s.pos++ {
		c := s.peek()
		if c == 0 {
			return "", false
		}
		if c == '"' && !escaped {
			break
		}
		escaped = c == '\\' && !escaped
		if len(raw) <= maxScannedText {
			raw = append(raw, c)
		}
	}
	s.pos++
	if len(raw) > maxScannedText {
		return "", true
	}
	v = string(raw)
	if strings.Contains(v, `\`) || !utf8.ValidString(v) {
		quoted := `"` + v + `"`
		v = ""
		_ = json.Unmarshal([]byte(quoted), &v)
	}
	return v, true
}

// skipString passes the string that starts here. Recordings are mostly long
// strings, so it searches and does not look at every byte; in steps, because a
// quote far away must not be searched for again after every escape.
func (s *scanner) skipString() bool {
	s.pos++
	for s.peek() != 0 {
		b := s.buf[s.pos:min(len(s.buf), s.pos+4<<10)]
		if i := bytes.IndexByte(b, '"'); i >= 0 {
			b = b[:i+1]
		}
		if i := bytes.IndexByte(b, '\\'); i >= 0 {
			s.pos += i + 1
			if s.peek() == 0 {
				return false
			}
			s.pos++
			continue
		}
		s.pos += len(b)
		if b[len(b)-1] == '"' {
			return true
		}
	}
	return false
}

// skip passes one value of any kind. It is false when the input ends in it.
func (s *scanner) skip() bool {
	for depth := 0; ; {
		switch c := s.space(); c {
		case 0:
			return false
		case '"':
			if !s.skipString() {
				return false
			}
		case '{', '[':
			depth++
			s.pos++
			continue
		case '}', ']':
			depth--
			s.pos++
		case ',', ':':
			if depth == 0 {
				return false
			}
			s.pos++
			continue
		default:
			for c != 0 && !strings.ContainsRune(" \t\r\n,:]}\"", rune(c)) {
				s.pos++
				c = s.peek()
			}
		}
		if depth <= 0 {
			return depth == 0
		}
	}
}

// each calls f at every value of the object or array that starts here, with
// the value's key in an object. f has to consume the value; it ends the walk
// with false. each is true when it reached the end of the container.
func (s *scanner) each(f func(key string) bool) bool {
	open := s.space()
	if open != '{' && open != '[' {
		return false
	}
	s.pos++
	for {
		switch c := s.space(); {
		case c == 0:
			return false
		case c == ',':
			s.pos++
			continue
		case c == '}' || c == ']':
			s.pos++
			return true
		case open == '{' && c != '"':
			return false
		}
		key := ""
		if open == '{' {
			var ok bool
			if key, ok = s.text(); !ok || s.space() != ':' {
				return false
			}
			s.pos++
		}
		if !f(key) {
			return false
		}
	}
}

// raw returns the value that starts here, a part of the scanned text.
func (s *scanner) raw() json.RawMessage {
	s.space()
	start := s.pos
	s.skip()
	return s.buf[start:s.pos:s.pos]
}

// items returns the elements of a JSON array, at most n. text is valid JSON.
func items(text json.RawMessage, n int) (out []json.RawMessage) {
	s := &scanner{buf: text}
	if s.space() != '[' {
		return nil
	}
	s.each(func(string) bool {
		out = append(out, s.raw())
		return len(out) < n
	})
	return out
}

// fields returns the members of a JSON object; ok is false when text is not
// one, or has more than maxFields. Keys are exact, where encoding/json would
// take an app's own `Token` for `token`. text is valid JSON.
func fields(text json.RawMessage) (out props, ok bool) {
	s := &scanner{buf: text}
	if s.space() != '{' {
		return nil, false
	}
	out = props{}
	return out, s.each(func(k string) bool {
		out[k] = s.raw()
		return len(out) <= maxFields
	})
}
