package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"time"

	"go.opentelemetry.io/collector/pdata/plog"
)

const (
	// inactivity is a little less than Datadog's 15 minutes: the end is the
	// expiry, the last action the bridge saw may have been a moment before it.
	inactivity  = 14 * time.Minute
	maxDuration = 4*time.Hour - time.Minute
)

// viewData is the part of a view event that changes. A view_update holds only
// what changed, and unmarshalling it onto the last state merges the two.
type viewData struct {
	View struct {
		LoadingType  str                 `json:"loading_type"`
		LoadingTime  *float64            `json:"loading_time"`
		Settled      *float64            `json:"network_settled_time"`
		TimeSpent    *float64            `json:"time_spent"`
		Action       counter             `json:"action"`
		Error        counter             `json:"error"`
		Crash        counter             `json:"crash"`
		Resource     counter             `json:"resource"`
		LongTask     counter             `json:"long_task"`
		FrozenFrame  counter             `json:"frozen_frame"`
		Frustration  counter             `json:"frustration"`
		FCP          *float64            `json:"first_contentful_paint"`
		LCP          *float64            `json:"largest_contentful_paint"`
		CLS          *float64            `json:"cumulative_layout_shift"`
		INP          *float64            `json:"interaction_to_next_paint"`
		INPTarget    str                 `json:"interaction_to_next_paint_target_selector"`
		FirstByte    *float64            `json:"first_byte"`
		Interactive  *float64            `json:"dom_interactive"`
		ContentReady *float64            `json:"dom_content_loaded"`
		DOMComplete  *float64            `json:"dom_complete"`
		LoadEvent    *float64            `json:"load_event"`
		MemoryAvg    *float64            `json:"memory_average"`
		MemoryMax    *float64            `json:"memory_max"`
		CPUTicks     *float64            `json:"cpu_ticks_per_second"`
		RefreshAvg   *float64            `json:"refresh_rate_average"`
		RefreshMin   *float64            `json:"refresh_rate_min"`
		SlowFrames   *float64            `json:"slow_frames_rate"`
		FreezeRate   *float64            `json:"freeze_rate"`
		Timings      map[string]*float64 `json:"custom_timings"`
	} `json:"view"`
	Flags   map[string]json.RawMessage `json:"feature_flags"`
	Privacy struct {
		ReplayLevel str `json:"replay_level"`
	} `json:"privacy"`
	partial bool // the bridge does not have all updates since the last full view
}

type counter struct {
	Count *float64 `json:"count"`
}

// bound keeps a state that lives as long as its view small, and returns about
// how much memory it takes.
func (d *viewData) bound() (size int) {
	d.View.INPTarget = str(truncate(string(d.View.INPTarget), maxAttrBytes))
	d.View.LoadingType = str(truncate(string(d.View.LoadingType), maxNameBytes))
	d.Privacy.ReplayLevel = str(truncate(string(d.Privacy.ReplayLevel), maxNameBytes))
	size = 1 << 10
	keepSmall(d.View.Timings, func(k string, _ *float64) bool { size += 100 + len(k); return true })
	keepSmall(d.Flags, func(k string, v json.RawMessage) bool {
		if len(v) > maxAttrBytes {
			return false
		}
		size += 100 + len(k) + len(v)
		return true
	})
	return size
}

func sortedKeys[V any](m map[string]V) []string { return slices.Sorted(maps.Keys(m)) }

func keepSmall[V any](m map[string]V, ok func(string, V) bool) {
	n := 0
	for _, k := range sortedKeys(m) {
		if len(k) > maxNameBytes || n == maxAttrs || !ok(k, m[k]) {
			delete(m, k)
		} else {
			n++
		}
	}
}

// hiddenView reports the two views the mobile SDKs make up for what happens
// before the first screen and in the background.
func hiddenView(name string) bool { return name == "ApplicationLaunch" || name == "Background" }

// view takes in one state of a view (spec section 7.1). start is the earliest
// view of the session in this request. ended is the view when this was its end.
func (t *translator) view(r *record, line []byte, start float64, leaving bool) (ended *view) {
	if r.sess == nil {
		return nil
	}
	v := t.sessions.view(r.sess, string(r.ev.View.ID))
	if v == nil {
		return nil
	}
	r.id = string(r.ev.View.ID)
	version := 0.0
	if r.ev.DD.DocumentVersion != nil {
		version = *r.ev.DD.DocumentVersion
	}
	full := r.ev.Type == "view"
	// Android sends some states twice, as an update and then in full; only the
	// full one says that the session is over.
	if v.version > 0 && version <= v.version && (version < v.version || !full || v.full) {
		return nil // a state the bridge already has, or a later one
	}
	skipped := version > v.version+1 // Android does; the next full view tells what those said
	if version > v.version || version == 0 {
		v.reported = false
	}
	v.version, v.full = version, full
	if v.data == nil || full {
		v.data = &viewData{partial: !full}
	} else if skipped {
		v.data.partial = true
	}
	_ = decode(line, v.data) // the line was read before
	size := v.data.bound()
	if v.start.IsZero() {
		v.start = r.at
	}
	if !full {
		// It names neither the app nor the view again.
		if known := r.sess.res; known.platform != "" {
			r.res = known
		}
		r.screen, r.url, r.user = firstString(r.screen, v.about.screen), firstString(r.url, v.about.url), firstString(r.user, v.about.user)
	}
	r.url = strings.Clone(r.url) // sanitised, it is a part of the whole
	v.about, r.sess.res = r.about, r.res
	t.sessions.touch(v, size+len(r.url), r.out.observed)
	if level := v.data.Privacy.ReplayLevel; level != "" {
		r.sess.masked = level != "allow"
	}

	if r.sess.started.IsZero() {
		r.startSession(start)
	}
	if !v.navigated {
		v.navigated = true
		r.navigate(v)
	}
	if v.start.After(r.sess.lastActive) {
		r.sess.lastActive = v.start
	}
	if active := r.ev.Session.IsActive; active != nil && !*active {
		r.endSession(v.end(r.out.observed), "")
	}
	if string(rawField(line, "is_active")) == "false" {
		return v
	}
	if leaving {
		t.vitals(v, r.out)
	}
	return nil
}

// rawField is one member of the event's view object.
func rawField(line []byte, name string) (out json.RawMessage) {
	members(line, func(k string, v json.RawMessage) bool {
		if k != "view" {
			return true
		}
		members(v, func(k string, v json.RawMessage) bool {
			if k == name {
				out = v
			}
			return out == nil
		})
		return false
	})
	return out
}

// end is when the view was last known to be there.
func (v *view) end(now time.Time) time.Time {
	end := v.start
	if v.data != nil && v.data.View.TimeSpent != nil && *v.data.View.TimeSpent > 0 {
		end = end.Add(time.Duration(min(*v.data.View.TimeSpent, float64(24*time.Hour))))
	}
	if end.After(now) && v.start.Before(now) {
		return now
	}
	return end
}

func (r *record) startSession(start float64) {
	who, at := r.about, r.at
	if start > 0 {
		if t := r.clock(&start); t.Before(at) {
			at = t
		}
	}
	device := string(r.ev.Usr.AnonymousID)
	previous := r.t.sessions.start(r.sess, device, at)
	lr := r.out.event(who, r.sess, "session.start", at, plog.SeverityNumberInfo)
	a := lr.Attributes()
	a.PutInt("ouo.session.started_at", at.UnixMilli())
	putStr(a, "session.previous_id", previous)
	putStr(a, "device.id", truncate(device, maxNameBytes))
	putNum(a, "ouo.datadog.session_sample_rate", r.ev.DD.Configuration.SessionSampleRate)
	putStr(a, "ouo.datadog.application_id", truncate(string(r.ev.Application.ID), maxNameBytes))
}

// endSession emits session.end once: Datadog's data shows a crash, and a
// session the SDK closed itself. For the latter it does not say why.
func (r *record) endSession(at time.Time, reason string) {
	x := r.sess
	if x == nil || x.ended {
		return
	}
	x.ended = true
	if at.Before(x.started) {
		at = x.started // a clock that was set back in between
	}
	if reason == "" {
		switch {
		case !x.started.IsZero() && at.Sub(x.started) >= maxDuration:
			reason = "max_duration"
		case at.Sub(x.lastActive) >= inactivity:
			reason = "inactivity"
		default:
			reason = "manual"
		}
	}
	lr := r.out.event(r.about, x, "session.end", at, plog.SeverityNumberInfo)
	a := lr.Attributes()
	a.PutStr("ouo.session.end_reason", reason)
	a.PutInt("ouo.session.ended_at", at.UnixMilli())
	if !x.started.IsZero() {
		a.PutInt("ouo.session.started_at", x.started.UnixMilli())
		a.PutInt("ouo.session.duration_ms", at.Sub(x.started).Milliseconds())
	}
	putStr(a, "device.id", truncate(string(r.ev.Usr.AnonymousID), maxNameBytes))
}

// navigate records that a page or a screen was opened.
func (r *record) navigate(v *view) {
	if r.web() {
		lr := r.emit("browser.navigation", plog.SeverityNumberInfo)
		a := lr.Attributes()
		putStr(a, "url.full", r.url)
		loading := v.data.View.LoadingType
		a.PutBool("browser.navigation.same_document", loading == "route_change" || loading == "session_renewal")
		return
	}
	if r.screen == "" {
		return
	}
	a := r.emit("navigation", plog.SeverityNumberInfo).Attributes()
	a.PutStr("url.path", screenPath(r.screen))
	a.PutStr("ouo.navigation.kind", "screen")
	if from := r.sess.screen; from != "" && from != r.screen {
		a.PutStr("ouo.navigation.from", screenPath(from))
	}
	r.sess.screen = r.screen
}

func screenPath(name string) string { return "/" + strings.TrimPrefix(name, "/") }

// thresholds of the web vitals (web.dev): good up to the first, poor above the second.
var thresholds = map[string][2]float64{
	"ttfb": {800, 1800}, "fcp": {1800, 3000}, "lcp": {2500, 4000}, "inp": {200, 500}, "cls": {0.1, 0.25},
}

// vitals reports a page load's web vitals once, when the page is hidden or
// closed for the first time, as the ouo browser SDK does.
func (t *translator) vitals(v *view, out *output) {
	if v.vitals || v.data == nil || v.about.res.platform != platformWeb {
		return
	}
	v.vitals = true
	d := &v.data.View
	if d.LoadingType != "initial_load" && d.LoadingType != "" {
		return // the numbers of a route change stay in its datadog.view record
	}
	at := v.end(out.observed)
	for _, m := range []struct {
		name  string
		value *float64
	}{{"ttfb", d.FirstByte}, {"fcp", d.FCP}, {"lcp", d.LCP}, {"cls", d.CLS}, {"inp", d.INP}} {
		if m.value == nil || *m.value < 0 {
			continue
		}
		value := *m.value
		if m.name != "cls" {
			value = toMs(value)
		}
		rating := "good"
		if value > thresholds[m.name][1] {
			rating = "poor"
		} else if value > thresholds[m.name][0] {
			rating = "needs-improvement"
		}
		a := out.event(v.about, v.sess, "browser.web_vital", at, plog.SeverityNumberInfo).Attributes()
		const prefix = "browser.web_vital."
		a.PutStr(prefix+"name", m.name)
		a.PutDouble(prefix+"value", value)
		a.PutDouble(prefix+"delta", value)
		a.PutStr(prefix+"id", v.id+"-"+m.name)
		a.PutStr(prefix+"rating", rating)
		a.PutStr(prefix+"navigation_type", "navigate")
		if m.name == "inp" {
			putStr(a, prefix+"attribution.interaction_target", string(d.INPTarget))
		}
	}
}

// finish reports a view's last state as one datadog.view record. A view that
// goes on after all (a laptop that slept) reports again, with a higher version.
func (t *translator) finish(v *view, out *output) {
	if v.data == nil || v.reported {
		return
	}
	t.vitals(v, out)
	v.reported = !v.data.partial
	d := &v.data.View
	a := out.event(v.about, v.sess, "datadog.view", v.end(out.observed), plog.SeverityNumberInfo).Attributes()
	a.PutBool("ouo.event.custom", true)
	const prefix = "ouo.datadog.view."
	a.PutInt(prefix+"document_version", int64(v.version))
	a.PutInt(prefix+"started_at", v.start.UnixMilli())
	if v.data.partial {
		a.PutBool(prefix+"partial", true)
	}
	putStr(a, prefix+"loading_type", string(d.LoadingType))
	for k, ns := range map[string]*float64{
		"loading_time_ms": d.LoadingTime, "network_settled_time_ms": d.Settled, "time_spent_ms": d.TimeSpent,
		"first_byte_ms": d.FirstByte, "dom_interactive_ms": d.Interactive, "dom_content_loaded_ms": d.ContentReady,
		"dom_complete_ms": d.DOMComplete, "load_event_ms": d.LoadEvent,
		"first_contentful_paint_ms": d.FCP, "largest_contentful_paint_ms": d.LCP, "interaction_to_next_paint_ms": d.INP,
	} {
		putMs(a, prefix+k, ns)
	}
	for k, n := range map[string]*float64{
		"action_count": d.Action.Count, "error_count": d.Error.Count, "crash_count": d.Crash.Count, "resource_count": d.Resource.Count,
		"long_task_count": d.LongTask.Count, "frozen_frame_count": d.FrozenFrame.Count, "frustration_count": d.Frustration.Count,
		"cumulative_layout_shift": d.CLS, "memory_average_bytes": d.MemoryAvg, "memory_max_bytes": d.MemoryMax,
		"cpu_ticks_per_second": d.CPUTicks, "refresh_rate_average": d.RefreshAvg, "refresh_rate_min": d.RefreshMin,
		"slow_frames_rate": d.SlowFrames, "freeze_rate": d.FreezeRate,
	} {
		putNum(a, prefix+k, n)
	}
	for k, ns := range d.Timings {
		putMs(a, "ouo.datadog.timing."+k+"_ms", ns)
	}
	if len(v.data.Flags) > 0 {
		flags, _ := json.Marshal(v.data.Flags)
		putScalars(a, "ouo.datadog.feature_flag.", flags, nil)
	}
	putStr(a, "ouo.datadog.event_id", v.id)
}
