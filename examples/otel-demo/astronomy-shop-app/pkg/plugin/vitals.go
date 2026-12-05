package plugin

import (
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	ouogo "github.com/ouo11y/ouo11y/libs/ouo-go"
)

// ouo-go reads one session's mobile vitals (Loki.SessionVitals) but has no reader for
// vitals across sessions, so this page reads the vital records with Loki.QueryRange and
// summarises them here: the newest vitalLimit records of each kind in the range.
const vitalLimit = 5000

// Dist is a distribution summary, nearest rank.
type Dist struct {
	Count int     `json:"count"`
	P50   float64 `json:"p50"`
	P75   float64 `json:"p75"`
	P90   float64 `json:"p90"`
	Max   float64 `json:"max"`
}

func distOf(xs []float64) Dist {
	if len(xs) == 0 {
		return Dist{}
	}
	sort.Float64s(xs)
	rank := func(q float64) float64 {
		i := int(math.Ceil(q*float64(len(xs)))) - 1
		return xs[max(i, 0)]
	}
	return Dist{Count: len(xs), P50: rank(0.5), P75: rank(0.75), P90: rank(0.9), Max: xs[len(xs)-1]}
}

// WebVital is one web vital (lcp, inp, cls, fcp, ttfb) with the SDK's own ratings
// (web-vitals thresholds), for one service or all ("").
type WebVital struct {
	Name             string `json:"name"`
	Service          string `json:"service,omitempty"`
	Dist             Dist   `json:"dist"`
	Good             int    `json:"good"`
	NeedsImprovement int    `json:"needs_improvement"`
	Poor             int    `json:"poor"`
}

// Named is a distribution with a name (an app start type, a screen).
type Named struct {
	Name string `json:"name"`
	Dist Dist   `json:"dist"`
}

// MobileVitals summarises the mobile vital records (docs/specs/mobile-vitals.md).
type MobileVitals struct {
	AppStart []Named `json:"app_start"` // by ouo.app.start.type (cold, warm)
	TTID     Dist    `json:"ttid_ms"`   // ouo.screen.display, every screen
	Screens  []Named `json:"screens"`   // TTID by screen, the 10 most shown
	Frames   struct {
		Total       int     `json:"total"`
		Slow        int     `json:"slow"`
		Frozen      int     `json:"frozen"`
		SlowRatio   float64 `json:"slow_ratio"`
		FrozenRatio float64 `json:"frozen_ratio"`
	} `json:"frames"`
	Stalls struct {
		Count     int     `json:"count"`
		TotalMs   float64 `json:"total_ms"`
		LongestMs float64 `json:"longest_ms"`
	} `json:"stalls"`
}

// VitalsAnswer is the Vitals page.
type VitalsAnswer struct {
	Web          []WebVital   `json:"web"`            // all services, by vital
	WebByService []WebVital   `json:"web_by_service"` // by service and vital
	Mobile       MobileVitals `json:"mobile"`
	// Truncated: a read hit vitalLimit, so the summary covers the newest records only.
	Truncated bool `json:"truncated"`
}

// vitalSelector is the stream selector for an event name pattern and the filters,
// checked with ouo-go's own rules before they reach LogQL.
func vitalSelector(eventName string, f ouogo.Filters) (string, error) {
	sel := `event_name=~"` + eventName + `"`
	if f.Project != "" {
		if !reProject.MatchString(f.Project) {
			return "", &ouogo.BadRequestError{Msg: "invalid project"}
		}
		sel += `, ouo_project_id="` + f.Project + `"`
	}
	if f.Service != "" {
		if !reValue.MatchString(f.Service) {
			return "", &ouogo.BadRequestError{Msg: "invalid service"}
		}
		sel += `, service_name="` + f.Service + `"`
	}
	return "{" + sel + "}", nil
}

func num(labels map[string]string, key string) (float64, bool) {
	f, err := strconv.ParseFloat(strings.TrimSpace(labels[key]), 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}

func (a *App) vitals(w http.ResponseWriter, r *http.Request) {
	tr, err := timeRange(r)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	f := filters(r)
	webSel, err := vitalSelector(`browser[.]web_vital`, f)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	mobSel, _ := vitalSelector(`ouo[.]app[.]start|ouo[.]screen[.]display|app[.]jank|ouo[.]stall`, f)
	// The same window rules as ouo-go's readers: default the last 24 hours, at most 30 days.
	from, to := tr.From, tr.To
	if to.IsZero() {
		to = a.now()
	}
	if from.IsZero() {
		from = to.Add(-24 * time.Hour)
	}
	if !from.Before(to) || to.Sub(from) > 30*24*time.Hour {
		writeErr(w, r, &ouogo.BadRequestError{Msg: "from must be before to, at most 30 days apart"})
		return
	}
	web, err := a.loki.QueryRange(r.Context(), webSel, from, to, vitalLimit, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	mob, err := a.loki.QueryRange(r.Context(), mobSel, from, to, vitalLimit, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	out := VitalsAnswer{Truncated: len(web) >= vitalLimit || len(mob) >= vitalLimit}
	out.Web, out.WebByService = webVitals(web)
	out.Mobile = mobileVitals(mob)
	writeJSON(w, out)
}

// webVitals groups browser.web_vital records (browser.web_vital.name, .value, .rating).
func webVitals(lines []ouogo.LokiLine) (all, byService []WebVital) {
	type acc struct {
		xs  []float64
		rat map[string]int
	}
	groups := map[[2]string]*acc{}
	add := func(k [2]string, v float64, rating string) {
		g := groups[k]
		if g == nil {
			g = &acc{rat: map[string]int{}}
			groups[k] = g
		}
		g.xs = append(g.xs, v)
		g.rat[rating]++
	}
	for _, l := range lines {
		name := l.Labels["browser_web_vital_name"]
		v, ok := num(l.Labels, "browser_web_vital_value")
		if name == "" || !ok {
			continue
		}
		rating := l.Labels["browser_web_vital_rating"]
		add([2]string{name, ""}, v, rating)
		add([2]string{name, l.Labels["service_name"]}, v, rating)
	}
	all, byService = []WebVital{}, []WebVital{}
	for k, g := range groups {
		wv := WebVital{Name: k[0], Service: k[1], Dist: distOf(g.xs), Good: g.rat["good"], NeedsImprovement: g.rat["needs-improvement"], Poor: g.rat["poor"]}
		if k[1] == "" {
			all = append(all, wv)
		} else {
			byService = append(byService, wv)
		}
	}
	order := map[string]int{"lcp": 0, "inp": 1, "cls": 2, "fcp": 3, "ttfb": 4}
	less := func(s []WebVital) func(i, j int) bool {
		return func(i, j int) bool {
			if s[i].Service != s[j].Service {
				return s[i].Service < s[j].Service
			}
			oi, iok := order[s[i].Name]
			oj, jok := order[s[j].Name]
			if iok != jok {
				return iok
			}
			if oi != oj {
				return oi < oj
			}
			return s[i].Name < s[j].Name
		}
	}
	sort.Slice(all, less(all))
	sort.Slice(byService, less(byService))
	return all, byService
}

// mobileVitals summarises ouo.app.start, ouo.screen.display, app.jank and ouo.stall.
func mobileVitals(lines []ouogo.LokiLine) MobileVitals {
	var m MobileVitals
	starts := map[string][]float64{}
	screens := map[string][]float64{}
	var ttids []float64
	for _, l := range lines {
		a := l.Labels
		switch a["event_name"] {
		case ouogo.VitalAppStart:
			if ms, ok := num(a, "ouo_app_start_duration_ms"); ok {
				typ := a["ouo_app_start_type"]
				if typ == "" {
					typ = "unknown"
				}
				starts[typ] = append(starts[typ], ms)
			}
		case ouogo.VitalScreenDisplay:
			if ms, ok := num(a, "ouo_screen_ttid_ms"); ok {
				ttids = append(ttids, ms)
				screen := a["app_screen_name"]
				if screen == "" {
					screen = "(unnamed)"
				}
				screens[screen] = append(screens[screen], ms)
			}
		case ouogo.VitalJank:
			t, _ := num(a, "ouo_frames_total")
			s, _ := num(a, "ouo_frames_slow")
			f, _ := num(a, "ouo_frames_frozen")
			m.Frames.Total += int(t)
			m.Frames.Slow += int(s)
			m.Frames.Frozen += int(f)
		case ouogo.VitalStall:
			c, _ := num(a, "ouo_stall_count")
			tot, _ := num(a, "ouo_stall_total_ms")
			lg, _ := num(a, "ouo_stall_longest_ms")
			m.Stalls.Count += int(c)
			m.Stalls.TotalMs += tot
			m.Stalls.LongestMs = max(m.Stalls.LongestMs, lg)
		}
	}
	m.AppStart = named(starts, 0)
	m.Screens = named(screens, 10)
	m.TTID = distOf(ttids)
	if m.Frames.Total > 0 {
		m.Frames.SlowRatio = math.Round(float64(m.Frames.Slow)/float64(m.Frames.Total)*10000) / 10000
		m.Frames.FrozenRatio = math.Round(float64(m.Frames.Frozen)/float64(m.Frames.Total)*10000) / 10000
	}
	return m
}

// named turns groups into distributions, most records first, at most limit (0: all).
func named(groups map[string][]float64, limit int) []Named {
	out := []Named{}
	for k, xs := range groups {
		out = append(out, Named{Name: k, Dist: distOf(xs)})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Dist.Count != out[j].Dist.Count {
			return out[i].Dist.Count > out[j].Dist.Count
		}
		return out[i].Name < out[j].Name
	})
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}
