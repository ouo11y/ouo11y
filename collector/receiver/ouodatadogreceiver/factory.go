package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"context"
	"sync"
	"time"

	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/config/confighttp"
	"go.opentelemetry.io/collector/consumer"
	"go.opentelemetry.io/collector/receiver"

	"github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver/internal/metadata"
)

// NewFactory returns the factory for the ouodatadog receiver. One instance (one
// HTTP server) serves both the logs and the traces pipelines it is used in.
func NewFactory() receiver.Factory {
	return receiver.NewFactory(
		metadata.Type,
		createDefaultConfig,
		receiver.WithLogs(createLogs, metadata.LogsStability),
		receiver.WithTraces(createTraces, metadata.TracesStability),
	)
}

func createDefaultConfig() component.Config {
	sc := confighttp.NewDefaultServerConfig()
	sc.NetAddr.Endpoint = "0.0.0.0:4322"
	sc.MaxRequestBodySize = 20 << 20 // the SDKs stop at 4 to 10 MB (spec section 3.1)
	// It would count from the request's headers and so cover the upload and the
	// upstream as well: a phone on a slow network got no answer to what Datadog
	// had taken, and would send it again.
	sc.WriteTimeout = 0
	return &Config{
		ServerConfig:        sc,
		UpstreamTimeout:     30 * time.Second,
		MaxTranslateBytes:   40 << 20,
		TranslateQueueSize:  10000,
		TranslateQueueBytes: 256 << 20,
		State:               StateConfig{MaxSessions: 100000, TTL: 4 * time.Hour, ViewIdle: 10 * time.Minute},
	}
}

// shared keeps one receiver per configuration, as ouosentry does.
var shared = struct {
	sync.Mutex
	m map[*Config]*datadogReceiver
}{m: map[*Config]*datadogReceiver{}}

func getOrCreate(set receiver.Settings, cfg *Config) (*datadogReceiver, error) {
	shared.Lock()
	defer shared.Unlock()
	if r, ok := shared.m[cfg]; ok {
		return r, nil
	}
	r, err := newReceiver(set, cfg)
	if err != nil {
		return nil, err
	}
	r.release = func() {
		shared.Lock()
		delete(shared.m, cfg)
		shared.Unlock()
	}
	shared.m[cfg] = r
	return r, nil
}

func createLogs(_ context.Context, set receiver.Settings, cfg component.Config, next consumer.Logs) (receiver.Logs, error) {
	r, err := getOrCreate(set, cfg.(*Config))
	if err != nil {
		return nil, err
	}
	r.logs = next
	return r, nil
}

func createTraces(_ context.Context, set receiver.Settings, cfg component.Config, next consumer.Traces) (receiver.Traces, error) {
	r, err := getOrCreate(set, cfg.(*Config))
	if err != nil {
		return nil, err
	}
	r.traces = next
	return r, nil
}
