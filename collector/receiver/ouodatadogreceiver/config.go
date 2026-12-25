package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"go.opentelemetry.io/collector/config/confighttp"
)

// upstreamNone answers locally instead of forwarding (spec section 3.3).
const upstreamNone = "none"

var (
	// ouoProjectIDRe matches the project ids the platform accepts (lowercase slug).
	ouoProjectIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	clientTokenRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
)

// Config is the receiver configuration (spec section 10). The HTTP server
// options are the standard confighttp ones; compression_algorithms is ignored
// because the receiver forwards the raw bytes.
type Config struct {
	// Named field with squash, never an anonymous embedding: an embedded
	// confighttp.ServerConfig promotes its Unmarshal method and confmap then
	// silently drops every sibling key (project/kb-archive/collector-components.md).
	ServerConfig confighttp.ServerConfig `mapstructure:",squash"`

	// UpstreamTimeout bounds the time to the headers of the upstream's answer and every pause in its body.
	UpstreamTimeout time.Duration `mapstructure:"upstream_timeout"`
	// MaxTranslateBytes bounds a request's decoded payload; larger ones are only forwarded.
	MaxTranslateBytes int64 `mapstructure:"max_translate_bytes"`
	// TranslateQueueSize and TranslateQueueBytes bound the translation queue.
	TranslateQueueSize  int   `mapstructure:"translate_queue_size"`
	TranslateQueueBytes int64 `mapstructure:"translate_queue_bytes"`
	// PassthroughUpstream receives requests with an unknown client token; empty refuses them.
	PassthroughUpstream string          `mapstructure:"passthrough_upstream"`
	State               StateConfig     `mapstructure:"state"`
	Projects            []ProjectConfig `mapstructure:"projects"`
}

// StateConfig bounds the per-session memory (spec section 6).
type StateConfig struct {
	MaxSessions int           `mapstructure:"max_sessions"`
	TTL         time.Duration `mapstructure:"ttl"`
	// ViewIdle is how long a view may go without an update before the last
	// state it reported counts as its final one.
	ViewIdle time.Duration `mapstructure:"view_idle"`
}

// ProjectConfig is one row of the project table.
type ProjectConfig struct {
	// ClientTokens are the Datadog client tokens (pub...) of this row.
	ClientTokens []string `mapstructure:"client_tokens"`
	// Upstream is the Datadog intake URL, or "none" to answer locally.
	Upstream     string `mapstructure:"upstream"`
	OuoProjectID string `mapstructure:"ouo_project_id"`
	// ServiceName overrides the service each event names.
	ServiceName string `mapstructure:"service_name"`
	// CopyContext copies the scalar attributes the app added to its own
	// actions, errors, vitals and logs (section 7.8). Unset means true.
	CopyContext *bool `mapstructure:"copy_context"`
	// ResourceTiming keeps the browser's static resources (scripts, images,
	// ...) as browser.resource_timing records. They are most of a page's events.
	ResourceTiming bool `mapstructure:"resource_timing"`
}

// Validate implements component.Config validation.
func (c *Config) Validate() error {
	var errs []error
	if c.UpstreamTimeout <= 0 || c.MaxTranslateBytes <= 0 || c.TranslateQueueSize <= 0 || c.TranslateQueueBytes <= 0 ||
		c.State.MaxSessions <= 0 || c.State.TTL <= 0 || c.State.ViewIdle <= 0 {
		errs = append(errs, errors.New("upstream_timeout, max_translate_bytes, translate_queue_size, translate_queue_bytes, state.max_sessions, state.ttl and state.view_idle must be positive"))
	}
	if c.PassthroughUpstream != "" && !validUpstream(c.PassthroughUpstream) {
		errs = append(errs, errors.New("passthrough_upstream must be an http(s) URL without a query"))
	}
	if len(c.Projects) == 0 {
		errs = append(errs, errors.New("projects must not be empty"))
	}
	seen := map[string]bool{}
	for i, p := range c.Projects {
		where := fmt.Sprintf("projects[%d]", i)
		if len(p.ClientTokens) == 0 {
			errs = append(errs, fmt.Errorf("%s: client_tokens must not be empty", where))
		}
		for _, t := range p.ClientTokens {
			if !clientTokenRe.MatchString(t) {
				errs = append(errs, fmt.Errorf("%s: a client token must be a bare Datadog client token", where))
			} else if seen[t] {
				errs = append(errs, fmt.Errorf("%s: a client token is already used by another entry", where))
			}
			seen[t] = true
		}
		if p.Upstream != upstreamNone && !validUpstream(p.Upstream) {
			errs = append(errs, fmt.Errorf("%s: upstream must be an http(s) URL without a query, or %q", where, upstreamNone))
		}
		if !ouoProjectIDRe.MatchString(p.OuoProjectID) {
			errs = append(errs, fmt.Errorf("%s: ouo_project_id must match %s", where, ouoProjectIDRe))
		}
	}
	return errors.Join(errs...)
}

func validUpstream(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && u.RawQuery == "" && u.Fragment == ""
}

// project is a resolved row of the table. The passthrough target is one too,
// with no OuoProjectID.
type project struct {
	ProjectConfig
	upstream *url.URL // nil: answer locally
}

func newProject(pc ProjectConfig) (*project, error) {
	p := &project{ProjectConfig: pc}
	if pc.Upstream == upstreamNone {
		return p, nil
	}
	u, err := url.Parse(strings.TrimRight(pc.Upstream, "/"))
	p.upstream = u
	return p, err
}

func (p *project) copyContext() bool { return p.CopyContext == nil || *p.CopyContext }

// id is the ouo project; empty for the passthrough and for no project at all.
func (p *project) id() string {
	if p == nil {
		return ""
	}
	return p.OuoProjectID
}
