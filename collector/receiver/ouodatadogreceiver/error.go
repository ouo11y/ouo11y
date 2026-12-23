package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"encoding/json"
	"path"
	"regexp"
	"strconv"
	"strings"

	"go.opentelemetry.io/collector/pdata/plog"
)

const (
	maxStackBytes = 64 << 10
	maxCauses     = 10
	maxFrames     = 512
	maxImages     = 2000 // read; only those the stack points into are kept
)

type ddError struct {
	ID            str             `json:"id"`
	Message       str             `json:"message"`
	Type          str             `json:"type"`
	Stack         str             `json:"stack"`
	HandlingStack str             `json:"handling_stack"`
	Handling      str             `json:"handling"`
	Source        str             `json:"source"`
	SourceType    str             `json:"source_type"`
	Category      str             `json:"category"`
	IsCrash       *bool           `json:"is_crash"`
	Fingerprint   str             `json:"fingerprint"`
	Causes        json.RawMessage `json:"causes"`
	BinaryImages  json.RawMessage `json:"binary_images"`
	Meta          struct {
		Process str `json:"process"`
	} `json:"meta"`
	Resource struct {
		Method     str      `json:"method"`
		URL        str      `json:"url"`
		StatusCode *float64 `json:"status_code"`
	} `json:"resource"`
}

// error translates an error event: an exception, or on mobile a request that
// got no answer (spec section 7.3).
func (r *record) error() {
	var e ddError
	_ = decode(r.ev.Error, &e)
	r.id = string(e.ID)
	if !r.web() && e.Source == "network" && e.Resource.URL != "" {
		r.requestFailed(string(e.Resource.Method), string(e.Resource.URL), e.Resource.StatusCode, string(e.Message))
		return
	}

	crash := e.IsCrash != nil && *e.IsCrash
	sev := plog.SeverityNumberError
	if crash {
		sev = plog.SeverityNumberFatal
	}
	typ, msg := firstString(truncate(string(e.Type), maxNameBytes*2), "Error"), truncate(string(e.Message), maxStackBytes/4)
	stack := e.stacktrace()
	if r.web() {
		msg, stack = sanitizeText(msg), sanitizeText(stack)
	}
	lr := r.emit("exception", sev)
	a := lr.Attributes()
	a.PutStr("exception.type", typ)
	a.PutStr("exception.message", msg)
	putStr(a, "exception.stacktrace", stack)
	a.PutBool("ouo.exception.handled", !crash && e.Handling != "unhandled")
	putStr(a, "ouo.datadog.error.source", truncate(string(e.Source), maxNameBytes))
	putStr(a, "ouo.datadog.error.source_type", truncate(string(e.SourceType), maxNameBytes))
	putStr(a, "ouo.datadog.error.category", truncate(string(e.Category), maxNameBytes))
	putStr(a, "ouo.datadog.error.fingerprint", truncate(string(e.Fingerprint), maxAttrBytes))
	r.context(a)
	if r.web() {
		putStr(a, "ouo.exception.source", webSource(e))
		return
	}
	a.PutBool("ouo.exception.fatal", crash)
	a.PutStr("ouo.exception.kind", mobileKind(e, crash))
	if e.Category == "App Hang" || e.Category == "ANR" {
		var ev struct {
			Freeze struct {
				Duration *float64 `json:"duration"`
			} `json:"freeze"`
		}
		_ = decode(r.line, &ev)
		putMs(a, "ouo.hang.duration_ms", ev.Freeze.Duration)
	}
	if frames, images := nativeFrames(string(e.Stack), e.BinaryImages, string(e.Meta.Process)); len(frames) > 0 {
		f, _ := json.Marshal(frames)
		i, _ := json.Marshal(images)
		a.PutStr("ouo.crash.frames", string(f))
		a.PutStr("ouo.crash.images", string(i))
	}
	body := typ
	if msg != "" {
		body += ": " + msg
	}
	lr.Body().SetStr(body)
	if crash {
		r.endSession(r.at, "crash")
	}
}

// webSource is the browser SDK's ouo.exception.source.
func webSource(e ddError) string {
	switch {
	case e.Source == "custom":
		return "manual"
	case e.Source == "console":
		return "console"
	case e.Handling == "unhandled":
		return "error" // thrown or rejected: Datadog does not say
	}
	return ""
}

func mobileKind(e ddError, crash bool) string {
	switch {
	case e.Category == "App Hang" || e.Category == "ANR":
		return "hang"
	case e.Category == "Watchdog Termination":
		return "termination"
	case e.Source == "console":
		return "console"
	case crash && e.SourceType != "react-native" && e.SourceType != "flutter":
		return "native"
	case crash || e.Handling == "unhandled":
		return "uncaught"
	}
	return "captured"
}

// stacktrace is the thrown error's stack and those of its causes. A console
// error has no stack of its own but the one of the call.
func (e ddError) stacktrace() string {
	stack := string(e.Stack)
	if stack == "" {
		_, stack, _ = strings.Cut(string(e.HandlingStack), "\n")
	}
	var b strings.Builder
	b.WriteString(frameLines(stack))
	for _, raw := range items(e.Causes, maxCauses) {
		var c struct {
			Type    str `json:"type"`
			Message str `json:"message"`
			Stack   str `json:"stack"`
		}
		_ = decode(raw, &c)
		text := frameLines(string(c.Stack))
		if text == "" {
			text = string(c.Type) + ": " + string(c.Message)
		}
		if b.Len() > maxStackBytes {
			break
		}
		b.WriteString("\nCaused by: " + text)
	}
	return strings.TrimSpace(truncate(b.String(), maxStackBytes))
}

// frameLines writes the browser SDK's frames, "  at fn @ url:1:2", as V8 does,
// "    at fn (url:1:2)", which every reader of stacks knows.
func frameLines(stack string) string {
	stack = strings.TrimRight(truncate(stack, maxStackBytes), "\n")
	if !strings.Contains(stack, " @ ") {
		return stack
	}
	lines := strings.Split(stack, "\n")
	for i, l := range lines {
		at, ok := strings.CutPrefix(strings.TrimLeft(l, " "), "at ")
		if !ok {
			continue
		}
		if cut := strings.LastIndex(at, " @ "); cut >= 0 {
			lines[i] = "    at " + at[:cut] + " (" + at[cut+3:] + ")"
		}
	}
	return strings.Join(lines, "\n")
}

// nativeFrame and nativeImage are the entries of ouo.crash.frames and
// ouo.crash.images, from which libs/ouo-go symbolicates against uploaded dSYMs.
type nativeFrame struct {
	InstructionAddr string `json:"instruction_addr"`
	ImageAddr       string `json:"image_addr"`
}

type nativeImage struct {
	CodeFile    string `json:"code_file"`
	DebugID     string `json:"debug_id"`
	ImageAddr   string `json:"image_addr"`
	ImageSize   uint64 `json:"image_size"`
	ImageVMAddr string `json:"image_vmaddr"`
}

// appleFrameRe is a frame of an Apple crash report:
// "3   TeaShop   0x0000000104a1c2f0 0x104a00000 + 115440".
var appleFrameRe = regexp.MustCompile(`^\d+\s+\S.*?\s+(0x[0-9a-fA-F]{1,16}) (0x[0-9a-fA-F]{1,16}) \+ \d+$`)

// mainVMAddr is where Apple's linker places an executable's text; a library's is at 0.
const mainVMAddr = "0x100000000"

// nativeFrames reads the frames of an Apple stack and the images they are in.
func nativeFrames(stack string, rawImages json.RawMessage, process string) (frames []nativeFrame, images []nativeImage) {
	if len(rawImages) == 0 {
		return nil, nil
	}
	used := map[uint64]bool{}
	for line := range strings.SplitSeq(truncate(stack, maxStackBytes), "\n") {
		m := appleFrameRe.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		base, _ := parseHex(m[2])
		used[base] = true
		if frames = append(frames, nativeFrame{InstructionAddr: m[1], ImageAddr: hexAddr(base)}); len(frames) == maxFrames {
			break
		}
	}
	name, _, _ := strings.Cut(process, " [") // "TeaShop [1234]"
	for _, raw := range items(rawImages, maxImages) {
		var img struct {
			UUID str `json:"uuid"`
			Name str `json:"name"`
			Load str `json:"load_address"`
			Max  str `json:"max_address"`
		}
		_ = decode(raw, &img)
		load, ok1 := parseHex(string(img.Load))
		end, ok2 := parseHex(string(img.Max))
		if !ok1 || !ok2 || end < load || !used[load] {
			continue
		}
		delete(used, load)
		vmaddr := "0x0"
		if string(img.Name) == name {
			vmaddr = mainVMAddr
		}
		images = append(images, nativeImage{
			CodeFile: truncate(path.Base(string(img.Name)), maxNameBytes), DebugID: truncate(string(img.UUID), 64),
			ImageAddr: hexAddr(load), ImageSize: end - load, ImageVMAddr: vmaddr,
		})
	}
	if len(images) == 0 {
		return nil, nil
	}
	return frames, images
}

func parseHex(s string) (uint64, bool) {
	v, err := strconv.ParseUint(strings.TrimPrefix(s, "0x"), 16, 64)
	return v, err == nil
}

func hexAddr(v uint64) string { return "0x" + strconv.FormatUint(v, 16) }
