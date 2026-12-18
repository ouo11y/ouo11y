package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"encoding/json"
	"path"
	"strconv"
	"strings"

	"go.opentelemetry.io/collector/pdata/plog"
)

const (
	maxStackBytes  = 32 << 10
	maxDebugImages = 64
)

// phException is one entry of $exception_list. All PostHog SDKs put the thrown
// error first and its causes after it, and the crash site last in the frames.
type phException struct {
	Type      flexString `json:"type"`
	Value     flexString `json:"value"`
	Mechanism struct {
		Type    flexString      `json:"type"`
		Handled json.RawMessage `json:"handled"`
	} `json:"mechanism"`
	Stacktrace struct {
		Frames json.RawMessage `json:"frames"`
	} `json:"stacktrace"`
	frames []phFrame
}

type phFrame struct {
	Function        flexString      `json:"function"`
	Module          flexString      `json:"module"`
	Filename        flexString      `json:"filename"`
	Package         flexString      `json:"package"`
	InstructionAddr flexString      `json:"instruction_addr"`
	ImageAddr       flexString      `json:"image_addr"`
	Lineno          flexString      `json:"lineno"`
	Colno           flexString      `json:"colno"`
	InApp           json.RawMessage `json:"in_app"`
}

func (r *record) exception(p props) {
	list := readExceptions(p["$exception_list"])
	if len(list) == 0 {
		// Before the list, SDKs sent the error in two properties.
		list = []phException{{Type: flexString(p.str("$exception_type")), Value: flexString(p.str("$exception_message"))}}
	}
	thrown := list[0]
	typ, msg := firstString(string(thrown.Type), "Error"), string(thrown.Value)
	mechanism, handled := string(thrown.Mechanism.Type), string(thrown.Mechanism.Handled) != "false"
	level := p.str("$exception_level")
	fatal := !r.web() && level == "fatal"

	sev := plog.SeverityNumberError
	if fatal {
		sev = plog.SeverityNumberFatal
	}
	lr := r.emit("exception", r.at, sev)
	a := lr.Attributes()
	a.PutStr("exception.type", typ)
	a.PutStr("exception.message", msg)
	stack := renderStack(list)
	if r.web() {
		stack = sanitizeStack(stack)
	}
	putStr(a, "exception.stacktrace", stack)
	a.PutBool("ouo.exception.handled", handled)
	putStr(a, "ouo.posthog.mechanism", mechanism)
	putStr(a, "ouo.posthog.exception_level", level)
	putStr(a, "ouo.posthog.exception_source", p.str("$exception_source"))
	if images := usedDebugImages(p["$debug_images"], list); len(images) > 0 {
		b, _ := json.Marshal(images)
		a.PutStr("ouo.posthog.debug_images", string(b))
	}
	if r.web() {
		putStr(a, "ouo.exception.source", webSource(mechanism, handled))
		return
	}

	a.PutBool("ouo.exception.fatal", fatal)
	a.PutStr("ouo.exception.kind", mobileKind(mechanism, handled))
	putStr(a, "app.screen.name", firstString(p.str("$screen_name"), r.sess.screen))
	body := typ
	if msg != "" {
		body += ": " + msg
	}
	lr.Body().SetStr(body)
	if fatal {
		r.crash()
	}
}

// readExceptions reads $exception_list; nil when an entry is not an exception.
func readExceptions(raw json.RawMessage) (list []phException) {
	for _, raw := range items(raw, maxExceptions) {
		var e phException
		if json.Unmarshal(raw, &e) != nil {
			return nil
		}
		// The crash site is last: of too many frames those at the end count.
		frames := items(e.Stacktrace.Frames, maxFields)
		frames = frames[max(0, len(frames)-maxFrames):]
		e.Stacktrace.Frames = nil
		for _, raw := range frames {
			var f phFrame
			if json.Unmarshal(raw, &f) != nil {
				return nil
			}
			e.frames = append(e.frames, f)
		}
		list = append(list, e)
	}
	return list
}

// crash ends the session at its fatal exception, the one end PostHog's data
// shows (spec section 6).
func (r *record) crash() {
	x := r.sess
	if x.id == "" || x.ended {
		return
	}
	x.ended = true
	if r.at.Before(x.started) {
		// iOS stamps a crash in whole seconds, which can be just before the start.
		r.at = x.started
	}
	a := r.emit("session.end", r.at, plog.SeverityNumberInfo).Attributes()
	a.PutStr("ouo.session.end_reason", "crash")
	a.PutInt("ouo.session.started_at", x.started.UnixMilli())
	a.PutInt("ouo.session.ended_at", r.at.UnixMilli())
	a.PutInt("ouo.session.duration_ms", r.at.Sub(x.started).Milliseconds())
}

// webSource maps a mechanism to the browser SDK's ouo.exception.source. The
// current posthog-js calls every mechanism "generic": with handled = true it is
// captureException, without it a thrown error or a rejection, which nothing
// tells apart, so that one has no source. Console capture has no counterpart.
func webSource(mechanism string, handled bool) string {
	switch {
	case mechanism == "onunhandledrejection":
		return "unhandledrejection"
	case mechanism == "onerror":
		return "error"
	case mechanism == "generic" && handled:
		return "manual"
	}
	return ""
}

func mobileKind(mechanism string, handled bool) string {
	switch mechanism {
	case "signal", "mach_exception", "nsexception":
		if !handled {
			return "native"
		}
	case "onunhandledrejection":
		return "unhandledrejection"
	case "onconsole":
		return "console"
	}
	if handled {
		return "captured"
	}
	return "uncaught"
}

// renderStack writes the stack text as the Sentry bridge does: the thrown
// error, then its causes, each with the crash site first.
func renderStack(list []phException) string {
	var b strings.Builder
	for i, e := range list {
		if i > 0 {
			b.WriteString("Caused by: ")
		}
		b.WriteString(string(e.Type))
		if e.Value != "" {
			b.WriteString(": " + string(e.Value))
		}
		b.WriteByte('\n')
		for j := len(e.frames) - 1; j >= 0 && b.Len() <= maxStackBytes; j-- {
			f := e.frames[j]
			b.WriteString("  at " + firstString(string(f.Function), "?") + " (" + f.location() + ")")
			if string(f.InApp) == "true" {
				b.WriteString(" [in app]")
			}
			b.WriteByte('\n')
		}
		if b.Len() > maxStackBytes {
			break
		}
	}
	return strings.TrimRight(truncate(b.String(), maxStackBytes), "\n")
}

func (f phFrame) location() string {
	loc := string(f.Filename)
	if loc == "" && f.InstructionAddr != "" {
		loc = f.nativeLocation()
	}
	loc = firstString(loc, string(f.Module), string(f.Package))
	if f.Lineno != "" && f.Lineno != "0" {
		loc += ":" + string(f.Lineno)
		if f.Colno != "" && f.Colno != "0" {
			loc += ":" + string(f.Colno)
		}
	}
	return loc
}

// nativeLocation renders an unsymbolicated native frame as Apple crash reports
// do, `<image> <address> <load address> + <offset>`, which is what atos needs.
func (f phFrame) nativeLocation() string {
	name := path.Base(firstString(string(f.Package), string(f.Module), "?"))
	instr, err1 := strconv.ParseUint(strings.TrimPrefix(string(f.InstructionAddr), "0x"), 16, 64)
	image, err2 := strconv.ParseUint(strings.TrimPrefix(string(f.ImageAddr), "0x"), 16, 64)
	if err1 != nil || err2 != nil || image == 0 || instr < image {
		return name + " " + string(f.InstructionAddr)
	}
	return name + " " + string(f.InstructionAddr) + " 0x" + strconv.FormatUint(image, 16) + " + " + strconv.FormatUint(instr-image, 10)
}

// debugImage is one $debug_images entry, with the fields the Sentry bridge keeps.
type debugImage struct {
	Type        flexString `json:"type"`
	CodeFile    flexString `json:"code_file"`
	DebugID     flexString `json:"debug_id"`
	ImageAddr   flexString `json:"image_addr"`
	ImageVMAddr flexString `json:"image_vmaddr,omitempty"`
	ImageSize   int64      `json:"image_size,omitempty"`
	Arch        flexString `json:"arch,omitempty"`
}

// usedDebugImages keeps the images the stack points into, by name, not path.
func usedDebugImages(raw json.RawMessage, list []phException) (out []debugImage) {
	used := map[string]bool{}
	for _, e := range list {
		for _, f := range e.frames {
			if f.ImageAddr != "" {
				used[strings.ToLower(string(f.ImageAddr))] = true
			}
		}
	}
	for _, raw := range items(raw, maxFields) {
		var img debugImage
		if json.Unmarshal(raw, &img) == nil && used[strings.ToLower(string(img.ImageAddr))] && len(out) < maxDebugImages {
			img.CodeFile = flexString(path.Base(string(img.CodeFile)))
			out = append(out, img)
		}
	}
	return out
}
