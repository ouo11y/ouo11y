package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"container/list"
	"crypto/sha256"
	"time"
)

const (
	// maxSeenRequests is how many accepted requests are remembered to skip a
	// resend: a client that lost the answer sends the same bytes again.
	maxSeenRequests = 20000
	// viewsPerSession bounds, on average, the views the bridge remembers.
	viewsPerSession = 4
	// maxPendingBytes bounds the states kept; above it the oldest are reported
	// early and forgotten.
	maxPendingBytes = 128 << 20
)

// sessions is what the translator remembers per Datadog session: an LRU with a
// TTL. Only the translation worker touches it, so it has no lock.
type sessions struct {
	cfg    StateConfig
	byKey  map[string]*session
	lru    *list.List          // of *session, newest first
	latest map[string]*session // the last session of a project's device
	views  int
	// pending are the views with a state, latest update first.
	pending      *list.List
	pendingBytes int
	seen         map[[sha256.Size]byte]struct{}
	ring         [][sha256.Size]byte
	next         int
}

type session struct {
	key, device string
	project     *project
	id          string // 32 hex
	elem        *list.Element
	lastSeen    time.Time
	started     time.Time // zero until session.start was emitted
	lastActive  time.Time // the user's last action or view
	ended       bool
	appStarted  bool
	masked      bool
	skew        time.Duration // of the device's clock, by the latest request that told
	screen      string
	res         resource // of its latest view
	views       map[string]*view
}

// view is one Datadog view. The SDK sends it again whenever it changes, each
// time with a higher document version; the last one holds the final numbers.
type view struct {
	sess      *session
	id        string // 32 hex
	about     about
	start     time.Time
	version   float64
	full      bool      // that version came as a whole view, not as an update
	reported  float64   // the version of the last datadog.view record that was not partial
	navigated bool      // the navigation record is out
	vitals    bool      // the web vitals are out
	data      *viewData // nil once idle
	elem      *list.Element
	updated   time.Time
	size      int // of data, about
	stream    stream
}

// stream is the replay of one view (spec section 8).
type stream struct {
	id       string
	sequence int64
	keyframe int64
}

func newSessions(cfg StateConfig) *sessions {
	return &sessions{
		cfg: cfg, byKey: map[string]*session{}, lru: list.New(), latest: map[string]*session{}, pending: list.New(),
		seen: map[[sha256.Size]byte]struct{}{},
	}
}

// get returns the session of an event, creating it when it is new; nil for an
// event without a session.
func (s *sessions) get(p *project, rawID string, now time.Time) *session {
	id := hexID(rawID)
	if id == "" {
		return nil
	}
	key := p.OuoProjectID + "/" + id
	x := s.byKey[key]
	if x == nil {
		x = &session{key: key, project: p, id: id, masked: true, views: map[string]*view{}}
		x.elem = s.lru.PushFront(x)
		s.byKey[key] = x
	}
	x.lastSeen = now
	s.lru.MoveToFront(x.elem)
	return x
}

func (s *sessions) view(x *session, rawID string) *view {
	id := hexID(rawID)
	if id == "" {
		return nil
	}
	v := x.views[id]
	if v == nil {
		v = &view{sess: x, id: id}
		x.views[id] = v
		s.views++
	}
	return v
}

// stale returns the oldest session when it is past its TTL or there are too many.
func (s *sessions) stale(now time.Time) *session {
	e := s.lru.Back()
	if e == nil {
		return nil
	}
	if x := e.Value.(*session); now.Sub(x.lastSeen) > s.cfg.TTL || s.lru.Len() > s.cfg.MaxSessions || s.views > viewsPerSession*s.cfg.MaxSessions {
		return x
	}
	return nil
}

func (s *sessions) forget(x *session) {
	for _, v := range x.views {
		s.settle(v)
	}
	s.views -= len(x.views)
	s.lru.Remove(x.elem)
	delete(s.byKey, x.key)
	if s.latest[x.device] == x {
		delete(s.latest, x.device)
	}
}

// touch remembers that v has a new state.
func (s *sessions) touch(v *view, size int, now time.Time) {
	s.pendingBytes += size - v.size
	v.updated, v.size = now, size
	if v.elem == nil {
		v.elem = s.pending.PushFront(v)
	} else {
		s.pending.MoveToFront(v.elem)
	}
}

// settle forgets the state of a view, and of what it is about all but the screen.
func (s *sessions) settle(v *view) {
	if v.elem != nil {
		s.pending.Remove(v.elem)
		s.pendingBytes -= v.size
		v.elem, v.data, v.size, v.about = nil, nil, 0, about{screen: v.about.screen}
	}
}

// start records that x started on a device and returns the id of the session
// before it there, if known.
func (s *sessions) start(x *session, device string, at time.Time) (previous string) {
	x.started = at
	if device == "" {
		return ""
	}
	x.device = x.project.OuoProjectID + "/" + hexID(device)
	if p := s.latest[x.device]; p != nil && !p.started.Before(at) {
		return "" // an older session arriving late does not replace the latest
	} else if p != nil {
		previous = p.id
	}
	s.latest[x.device] = x
	return previous
}

// duplicate reports whether the project sent these bytes before, and remembers them.
func (s *sessions) duplicate(p *project, track string, body []byte) bool {
	h := sha256.New()
	_, _ = h.Write([]byte(p.OuoProjectID + "\x00" + track + "\x00"))
	_, _ = h.Write(body)
	sum := [sha256.Size]byte(h.Sum(nil))
	if _, ok := s.seen[sum]; ok {
		return true
	}
	s.seen[sum] = struct{}{}
	if len(s.ring) < maxSeenRequests {
		s.ring = append(s.ring, sum)
	} else {
		delete(s.seen, s.ring[s.next])
		s.ring[s.next] = sum
		s.next = (s.next + 1) % maxSeenRequests
	}
	return false
}
