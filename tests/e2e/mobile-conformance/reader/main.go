// Command reader reads the sessions of one conformance run with libs/ouo-go only and prints
// one JSON document (checks.mjs, `data.reader`). It proves that ouo-go reads what an SDK sent.
//
//	go run . -project demo -service conformance-android-ab12 -from <ms> -to <ms> <session id>...
//
// Stores: OUO_LOKI_URL, OUO_TEMPO_URL, OUO_MUNINN_URL, OUO_MUNINN_READ_TOKEN.
package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	ouogo "github.com/ouo11y/ouo11y/libs/ouo-go"
)

const framesFormat = "ouo-frames/3"

type output struct {
	// Health is ouo-go's class counts per service.version (the scenario).
	Health map[string]ouogo.HealthBucket `json:"health"`
	// Funnel is the sessions at each step of page:/Home, page:/Products, page:/Cart in `journey`.
	Funnel   []int              `json:"funnel"`
	Sessions map[string]session `json:"sessions"`
}

type session struct {
	Events    []string             `json:"events"` // names, oldest first
	Truncated bool                 `json:"truncated"`
	Vitals    *ouogo.SessionVitals `json:"vitals"`
	TraceIDs  []string             `json:"trace_ids"`
	Replays   []replay             `json:"replays"`
}

type replay struct {
	*ouogo.Manifest
	Formats []string `json:"formats"`
	Frames  []frame  `json:"frames"`
	// Problems are chunk bodies that are not valid ouo-frames/3.
	Problems []string `json:"problems"`
}

// frame is one `frame` or `patch` line of a chunk, without its images.
type frame struct {
	T      int64  `json:"t"`
	Type   string `json:"type"`
	Reason string `json:"reason"`
}

func main() {
	log.SetFlags(0)
	project := flag.String("project", "demo", "ouo project id")
	service := flag.String("service", "", "service.name of the run")
	from := flag.Int64("from", 0, "range start, Unix ms")
	to := flag.Int64("to", 0, "range end, Unix ms")
	flag.Parse()
	r := ouogo.TimeRange{From: time.UnixMilli(*from), To: time.UnixMilli(*to)}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	out, err := read(ctx, *project, *service, r, flag.Args())
	if err != nil {
		log.Fatal(err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		log.Fatal(err)
	}
}

func read(ctx context.Context, project, service string, r ouogo.TimeRange, ids []string) (*output, error) {
	loki := &ouogo.Loki{URL: os.Getenv("OUO_LOKI_URL")}
	tempo := &ouogo.Tempo{URL: os.Getenv("OUO_TEMPO_URL")}
	muninn := &ouogo.Muninn{URL: os.Getenv("OUO_MUNINN_URL"), ReadToken: os.Getenv("OUO_MUNINN_READ_TOKEN")}
	out := &output{Health: map[string]ouogo.HealthBucket{}, Sessions: map[string]session{}}

	health, err := loki.Health(ctx, ouogo.HealthQuery{TimeRange: r, Filters: ouogo.Filters{Project: project, Service: service}})
	if err != nil {
		return nil, fmt.Errorf("health: %w", err)
	}
	for _, b := range health.Buckets {
		out.Health[b.ServiceVersion] = b
	}

	steps, err := ouogo.ParseFunnelSteps("page:/Home,page:/Products,page:/Cart")
	if err != nil {
		return nil, err
	}
	funnel, err := loki.Funnel(ctx, ouogo.FunnelQuery{TimeRange: r, Steps: steps, Filters: ouogo.Filters{Project: project, Service: service, Release: "journey"}})
	if err != nil {
		return nil, fmt.Errorf("funnel: %w", err)
	}
	for _, s := range funnel.Steps {
		out.Funnel = append(out.Funnel, s.Sessions)
	}

	for _, id := range ids {
		s := session{Events: []string{}, Replays: []replay{}}
		events, err := loki.SessionEvents(ctx, project, id, r)
		if err != nil && !errors.Is(err, ouogo.ErrNotFound) {
			return nil, fmt.Errorf("events of %s: %w", id, err)
		}
		if err == nil {
			s.Truncated = events.Truncated
			for _, e := range events.Events {
				s.Events = append(s.Events, e.Name)
			}
		}
		if s.Vitals, err = loki.SessionVitals(ctx, project, id, r); err != nil {
			return nil, fmt.Errorf("vitals of %s: %w", id, err)
		}
		if s.TraceIDs, err = tempo.TraceIDs(ctx, id, r); err != nil {
			return nil, fmt.Errorf("traces of %s: %w", id, err)
		}
		list, err := muninn.ListReplays(ctx, project, id)
		if err != nil {
			return nil, fmt.Errorf("replays of %s: %w", id, err)
		}
		for _, sum := range list {
			rep, err := readReplay(ctx, muninn, project, id, sum)
			if err != nil {
				return nil, fmt.Errorf("replay %s of %s: %w", sum.ReplayID, id, err)
			}
			s.Replays = append(s.Replays, *rep)
		}
		out.Sessions[id] = s
	}
	return out, nil
}

func readReplay(ctx context.Context, m *ouogo.Muninn, project, id string, sum ouogo.ReplaySummary) (*replay, error) {
	manifest, err := m.Manifest(ctx, project, id, sum.ReplayID)
	if err != nil {
		return nil, err
	}
	rep := &replay{Manifest: manifest, Formats: sum.Formats, Frames: []frame{}, Problems: []string{}}
	for _, st := range manifest.Streams {
		for _, c := range st.Chunks {
			if c.Format != framesFormat {
				continue
			}
			body, err := m.Chunk(ctx, project, id, sum.ReplayID, st.StreamID, c.Sequence)
			if err != nil {
				return nil, err
			}
			frames, err := parseFrames(body.Body, c.Keyframe)
			if err != nil {
				rep.Problems = append(rep.Problems, fmt.Sprintf("chunk %d: %v", c.Sequence, err))
			}
			rep.Frames = append(rep.Frames, frames...)
		}
	}
	return rep, nil
}

// parseFrames reads the newline-delimited events of an ouo-frames/3 chunk: `frame` (a JPEG),
// `patch` (JPEG rectangles) and `touch`. A keyframe chunk starts with a `frame`.
func parseFrames(body []byte, keyframe bool) ([]frame, error) {
	var out []frame
	first := true
	for line := range bytes.SplitSeq(body, []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var e struct {
			frame
			JPEG    string `json:"jpeg"`
			Patches []struct {
				JPEG string `json:"jpeg"`
			} `json:"patches"`
		}
		if err := json.Unmarshal(line, &e); err != nil {
			return out, fmt.Errorf("line is not JSON: %w", err)
		}
		if first && keyframe && e.Type != "frame" {
			return out, fmt.Errorf("a keyframe chunk starts with %q, want a frame", e.Type)
		}
		first = false
		switch e.Type {
		case "frame":
			if !isJPEG(e.JPEG) {
				return out, errors.New("a frame without a JPEG")
			}
		case "patch":
			if len(e.Patches) == 0 {
				return out, errors.New("a patch event without patches")
			}
			for _, p := range e.Patches {
				if !isJPEG(p.JPEG) {
					return out, errors.New("a patch without a JPEG")
				}
			}
		default: // touch
			continue
		}
		out = append(out, e.frame)
	}
	return out, nil
}

func isJPEG(s string) bool {
	b, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(s, "="))
	return err == nil && len(b) > 2 && b[0] == 0xff && b[1] == 0xd8
}
