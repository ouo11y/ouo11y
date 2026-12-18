package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"go.opentelemetry.io/collector/config/confighttp"
)

// upstreamNone answers locally instead of forwarding (spec section 3.3).
const upstreamNone = "none"

// ouoProjectIDRe matches the project ids the platform accepts (lowercase slug).
var ouoProjectIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

// Config is the receiver configuration (spec section 10). The HTTP server
// options are the standard confighttp ones; compression_algorithms is ignored
// because the receiver forwards the raw bytes.
type Config struct {
	// Named field with squash, never an anonymous embedding: an embedded
	// confighttp.ServerConfig promotes its Unmarshal method and confmap then
	// silently drops every sibling key (project/kb-archive/collector-components.md).
	ServerConfig confighttp.ServerConfig `mapstructure:",squash"`

	// UpstreamTimeout bounds the time to the upstream's response headers.
	UpstreamTimeout time.Duration `mapstructure:"upstream_timeout"`
	// MaxTranslateBytes bounds a decoded body; larger ones are only forwarded.
	MaxTranslateBytes int64 `mapstructure:"max_translate_bytes"`
	// TranslateQueueSize and TranslateQueueBytes bound the translation queue.
	TranslateQueueSize  int   `mapstructure:"translate_queue_size"`
	TranslateQueueBytes int64 `mapstructure:"translate_queue_bytes"`
	// PassthroughUpstream receives requests without a known token (section 3.2).
	// Required when the projects have different upstreams.
	PassthroughUpstream       string          `mapstructure:"passthrough_upstream"`
	PassthroughAssetsUpstream string          `mapstructure:"passthrough_assets_upstream"`
	State                     StateConfig     `mapstructure:"state"`
	Projects                  []ProjectConfig `mapstructure:"projects"`
}

// StateConfig bounds the per-session memory (spec section 6).
type StateConfig struct {
	MaxSessions int           `mapstructure:"max_sessions"`
	TTL         time.Duration `mapstructure:"ttl"`
}

// ProjectConfig is one row of the project table.
type ProjectConfig struct {
	// Tokens are the PostHog project tokens (phc_...) of this row.
	Tokens []string `mapstructure:"tokens"`
	// Upstream is the PostHog ingestion URL, or "none" to answer locally.
	Upstream string `mapstructure:"upstream"`
	// AssetsUpstream serves /static and /array; empty derives it (section 3.1).
	AssetsUpstream string `mapstructure:"assets_upstream"`
	OuoProjectID   string `mapstructure:"ouo_project_id"`
	ServiceName    string `mapstructure:"service_name"`
	// CopyProperties copies scalar properties of the app's own events (section
	// 7.6). Unset means true.
	CopyProperties *bool `mapstructure:"copy_properties"`
	// RemoteConfig overrides keys of the default remote config that
	// `upstream: none` answers with (section 3.3).
	RemoteConfig map[string]any `mapstructure:"remote_config"`
}

// Validate implements component.Config validation.
func (c *Config) Validate() error {
	var errs []error
	if c.UpstreamTimeout <= 0 || c.MaxTranslateBytes <= 0 || c.TranslateQueueSize <= 0 || c.TranslateQueueBytes <= 0 ||
		c.State.MaxSessions <= 0 || c.State.TTL <= 0 {
		errs = append(errs, errors.New("upstream_timeout, max_translate_bytes, translate_queue_size, translate_queue_bytes, state.max_sessions and state.ttl must be positive"))
	}
	checkURL := func(where, s string) {
		if s != "" && !validUpstream(s) {
			errs = append(errs, fmt.Errorf("%s must be an http(s) URL without a query", where))
		}
	}
	checkURL("passthrough_upstream", c.PassthroughUpstream)
	checkURL("passthrough_assets_upstream", c.PassthroughAssetsUpstream)
	if c.PassthroughAssetsUpstream != "" && c.PassthroughUpstream == "" {
		errs = append(errs, errors.New("passthrough_assets_upstream needs passthrough_upstream"))
	}
	if len(c.Projects) == 0 {
		errs = append(errs, errors.New("projects must not be empty"))
	}
	if c.PassthroughUpstream == "" && slices.ContainsFunc(c.Projects, func(p ProjectConfig) bool { return !sameUpstream(p, c.Projects[0]) }) {
		// A body without a readable token could be for any of them: the first row
		// would lose it or show it to another project's PostHog.
		errs = append(errs, errors.New("passthrough_upstream is required when the projects do not all have the same upstream"))
	}
	seen := map[string]bool{}
	for i, p := range c.Projects {
		where := fmt.Sprintf("projects[%d]", i)
		if len(p.Tokens) == 0 {
			errs = append(errs, fmt.Errorf("%s: tokens must not be empty", where))
		}
		for _, t := range p.Tokens {
			if t == "" || strings.ContainsAny(t, " /?&#") {
				errs = append(errs, fmt.Errorf("%s: a token must be a bare PostHog project token", where))
			} else if seen[t] {
				errs = append(errs, fmt.Errorf("%s: a token is already used by another entry", where))
			}
			seen[t] = true
		}
		if p.Upstream != upstreamNone && !validUpstream(p.Upstream) {
			errs = append(errs, fmt.Errorf("%s: upstream must be an http(s) URL without a query, or %q", where, upstreamNone))
		}
		checkURL(where+": assets_upstream", p.AssetsUpstream)
		if len(p.RemoteConfig) > 0 && p.Upstream != upstreamNone {
			errs = append(errs, fmt.Errorf("%s: remote_config is only used with upstream: none", where))
		}
		if !ouoProjectIDRe.MatchString(p.OuoProjectID) {
			errs = append(errs, fmt.Errorf("%s: ouo_project_id must match %s", where, ouoProjectIDRe))
		}
		if p.ServiceName == "" {
			errs = append(errs, fmt.Errorf("%s: service_name must not be empty", where))
		}
	}
	return errors.Join(errs...)
}

func sameUpstream(a, b ProjectConfig) bool {
	return strings.TrimRight(a.Upstream, "/") == strings.TrimRight(b.Upstream, "/")
}

func validUpstream(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && u.RawQuery == ""
}

// project is a resolved row of the table. The passthrough target is one too,
// with no OuoProjectID.
type project struct {
	ProjectConfig
	upstream *url.URL // nil: answer locally
	assets   *url.URL // nil: no assets
}

func newProject(pc ProjectConfig) (*project, error) {
	p := &project{ProjectConfig: pc}
	parse := func(s string) (*url.URL, error) {
		u, err := url.Parse(s)
		if err == nil {
			u.Path = strings.TrimRight(u.Path, "/")
			u.RawPath = ""
		}
		return u, err
	}
	var err error
	if pc.Upstream != upstreamNone {
		if p.upstream, err = parse(pc.Upstream); err != nil {
			return nil, err
		}
		p.assets = p.upstream
		// PostHog Cloud serves assets from a second host.
		if h := p.upstream.Host; h == "us.i.posthog.com" || h == "eu.i.posthog.com" {
			a := *p.upstream
			a.Host = h[:2] + "-assets" + h[2:]
			p.assets = &a
		}
	}
	if pc.AssetsUpstream != "" {
		if p.assets, err = parse(pc.AssetsUpstream); err != nil {
			return nil, err
		}
	}
	return p, nil
}

func (p *project) copyProperties() bool { return p.CopyProperties == nil || *p.CopyProperties }
