// Command readers prints what libs/ouo-go answers for the given sessions: is
// the session listed, its health, its pages or screens, its replay. verify.mjs
// compares that with the capture: a bridged session has to read like a native one.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net/url"
	"os"
	"time"

	ouogo "github.com/ouo11y/ouo11y/libs/ouo-go"
)

type session struct {
	Listed        bool     `json:"listed"`
	Replay        bool     `json:"replay"`
	Events        int      `json:"events"`
	Errors        int      `json:"errors"`
	Pages         []string `json:"pages"`
	StartOffsetMS int64    `json:"start_offset_ms"` // the first record against session.start
	User          string   `json:"user,omitempty"`
}

func main() {
	project := flag.String("project", "demo", "ouo project")
	from := flag.Int64("from", 0, "start of the range, Unix ms")
	funnel := flag.String("funnel", "", "funnel steps (page:/a,event:b)")
	flag.Parse()
	ctx := context.Background()
	loki := &ouogo.Loki{URL: os.Getenv("OUO_LOKI_URL")}
	muninn := &ouogo.Muninn{URL: os.Getenv("OUO_MUNINN_URL"), Tenant: "anonymous", ReadToken: os.Getenv("MUNINN_READ_TOKEN")}
	r := ouogo.TimeRange{From: time.UnixMilli(*from), To: time.Now().Add(time.Minute)}

	list, err := loki.ListSessions(ctx, ouogo.SessionQuery{TimeRange: r, Project: *project, Limit: 1000})
	check(err)
	out := map[string]*session{}
	first, last := time.Now().UnixMilli(), int64(0)
	for _, id := range flag.Args() {
		ev, err := loki.SessionEvents(ctx, *project, id, r)
		check(err)
		s := &session{Events: len(ev.Events), Errors: ev.Session.ErrorCount, User: ev.Session.User, Pages: []string{}}
		started := ev.Events[0].Time
		for _, e := range ev.Events {
			switch e.Name {
			case "session.start":
				started = e.Time
			case "navigation":
				s.Pages = append(s.Pages, e.Attributes["url_path"])
			case "browser.navigation":
				if u, err := url.Parse(e.Attributes["url_full"]); err == nil {
					s.Pages = append(s.Pages, u.Path)
				}
			}
		}
		s.StartOffsetMS = ev.Events[0].Time - started
		for _, l := range list.Sessions {
			s.Listed = s.Listed || l.ID == id
		}
		replays, err := muninn.ListReplays(ctx, *project, id)
		check(err)
		s.Replay = len(replays) == 1
		first, last = min(first, started), max(last, ev.Session.End)
		out[id] = s
	}
	// Health and funnels are about a range. Runs are sequential: in this one only the given sessions started.
	r = ouogo.TimeRange{From: time.UnixMilli(first), To: time.UnixMilli(last + 1)}
	h, err := loki.Health(ctx, ouogo.HealthQuery{TimeRange: r, Filters: ouogo.Filters{Project: *project}, Lookback: time.Millisecond})
	check(err)
	steps := []int{}
	if *funnel != "" {
		fs, err := ouogo.ParseFunnelSteps(*funnel)
		check(err)
		f, err := loki.Funnel(ctx, ouogo.FunnelQuery{TimeRange: r, Filters: ouogo.Filters{Project: *project}, Steps: fs})
		check(err)
		for _, s := range f.Steps {
			steps = append(steps, s.Sessions)
		}
	}
	check(json.NewEncoder(os.Stdout).Encode(map[string]any{"sessions": out, "health": h.Totals, "funnel": steps}))
}

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
