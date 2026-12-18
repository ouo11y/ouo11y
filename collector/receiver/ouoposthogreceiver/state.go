package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"hash/maphash"
	"slices"
	"strings"
	"time"
)

const (
	// maxSeenEvents is how many event uuids a session remembers to skip
	// resends. SDK batches hold at most 100 events.
	maxSeenEvents = 512
	// maxWindows bounds the windows (browser tabs) of one session.
	maxWindows = 256
)

// sessions is what the translator remembers per PostHog session: an LRU with a
// TTL. Only the translation worker touches it, so it has no lock.
type sessions struct {
	max    int
	ttl    time.Duration
	byKey  map[string]*list.Element // of *session, newest first
	lru    *list.List
	latest map[string]*session // the last session of a project and distinct id
	seed   maphash.Seed
	// knownSince: a session whose id is older than this may have had records the
	// bridge no longer remembers (it restarted, or evicted the session).
	knownSince time.Time
}

type session struct {
	key, distinct string
	id            string    // session.id: 32 hex, empty for events without a session
	rawIDTime     time.Time // the start a UUIDv7 id carries, by the device's clock
	idTime        time.Time // the same, corrected
	started       time.Time // zero until session.start was emitted
	lastSeen      time.Time
	ended         bool
	screen        string
	appState      string
	seen          []uint64 // ring of event uuid hashes
	seenNext      int
	windows       map[string]*window
}

// window is one browser tab (the whole app on mobile): its replay stream.
type window struct {
	streaming bool // sequence and keyframe are valid
	sequence  int64
	keyframe  int64 // sequence of the latest keyframe chunk, the stream's first before that
	masked    bool
}

func newSessions(cfg StateConfig, now time.Time) *sessions {
	return &sessions{
		max: cfg.MaxSessions, ttl: cfg.TTL, knownSince: now, seed: maphash.MakeSeed(),
		byKey: map[string]*list.Element{}, latest: map[string]*session{}, lru: list.New(),
	}
}

// get returns the session of an event, creating it when it is new. Events
// without a session id share one entry per distinct id, for the de-duplication.
func (s *sessions) get(project, rawID, distinct string, now time.Time, skew time.Duration) *session {
	for e := s.lru.Back(); e != nil && now.Sub(e.Value.(*session).lastSeen) > s.ttl; e = s.lru.Back() {
		s.evict(e)
	}
	// Ids are remembered as hexID writes them: an app's own may be of any length.
	id, distinct := hexID(rawID), project+"/"+hexID(distinct)
	key := project + "//" + id
	if id == "" {
		key = distinct
	}
	if e := s.byKey[key]; e != nil {
		x := e.Value.(*session)
		x.lastSeen = now
		s.lru.MoveToFront(e)
		return x
	}
	if s.lru.Len() >= s.max {
		s.evict(s.lru.Back())
	}
	x := &session{key: key, distinct: distinct, id: id, lastSeen: now, windows: map[string]*window{}}
	// A time after the receipt is none: believed, it would make every session
	// up to then look forgotten once this one is evicted.
	if t := uuidTime(rawID); !t.IsZero() && t.Add(skew).Sub(now) < ignoredSkew {
		x.rawIDTime, x.idTime = t, t.Add(skew)
	}
	s.byKey[key] = s.lru.PushFront(x)
	return x
}

func (s *sessions) evict(e *list.Element) {
	x := e.Value.(*session)
	s.lru.Remove(e)
	delete(s.byKey, x.key)
	if s.latest[x.distinct] == x {
		delete(s.latest, x.distinct)
	}
	if x.idTime.After(s.knownSince) {
		s.knownSince = x.idTime
	}
}

// start records that x started and returns the id of the same person's session
// before it, if known.
func (s *sessions) start(x *session, at time.Time) (previous string) {
	x.started = at
	if p := s.latest[x.distinct]; p != nil && p.started.Before(at) {
		previous = p.id
	} else if p != nil {
		return "" // an older session arriving late does not replace the latest
	}
	s.latest[x.distinct] = x
	return previous
}

// duplicate reports whether the event uuid was translated before, and
// remembers it.
func (s *sessions) duplicate(x *session, uuid string) bool {
	if uuid == "" {
		return false
	}
	h := maphash.String(s.seed, uuid)
	if slices.Contains(x.seen, h) {
		return true
	}
	if len(x.seen) < maxSeenEvents {
		x.seen = append(x.seen, h)
	} else {
		x.seen[x.seenNext] = h
		x.seenNext = (x.seenNext + 1) % maxSeenEvents
	}
	return false
}

// window returns the session's window, nil when it already has too many.
func (x *session) window(id string) *window {
	id = hexID(id)
	w := x.windows[id]
	if w == nil && len(x.windows) < maxWindows {
		w = &window{masked: true}
		x.windows[id] = w
	}
	return w
}

// stream returns the window with its replay counter ready (spec section 8). A
// stream the bridge cannot have forgotten starts at 0. Any other may already
// have chunks in Muninn, which refuses a second chunk for a sequence, so it
// goes on from the time of receipt in hundredths of a second: beyond anything
// the stream used before, as long as it got fewer than 100 chunks a second.
func (x *session) stream(id string, received, knownSince time.Time) *window {
	w := x.window(id)
	if w != nil && !w.streaming {
		w.streaming = true
		if !x.idTime.After(knownSince) {
			w.sequence = received.UnixMilli() / 10 % restartSequences
			w.keyframe = w.sequence
		}
	}
	return w
}

// restartSequences makes the number wrap every 104 days, with room to count on
// below Muninn's highest sequence (999 999 999).
const restartSequences = 900_000_000

// hexID writes an id as ouo and Muninn want it: 32 lowercase hex characters. A
// UUID loses its dashes; anything else (apps may set their own session ids) is
// hashed. The empty id stays empty.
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

// uuidTime returns the millisecond time a UUIDv7 starts with, else zero.
func uuidTime(s string) time.Time {
	h := strings.ReplaceAll(s, "-", "")
	b, err := hex.DecodeString(h)
	if err != nil || len(b) != 16 || b[6]>>4 != 7 {
		return time.Time{}
	}
	var ms int64
	for _, c := range b[:6] {
		ms = ms<<8 | int64(c)
	}
	return time.UnixMilli(ms).UTC()
}
