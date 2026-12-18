package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"context"
	"time"

	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/config/confighttp"
	"go.opentelemetry.io/collector/consumer"
	"go.opentelemetry.io/collector/receiver"

	"github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver/internal/metadata"
)

// NewFactory returns the factory for the ouoposthog receiver.
func NewFactory() receiver.Factory {
	return receiver.NewFactory(
		metadata.Type,
		createDefaultConfig,
		receiver.WithLogs(createLogs, metadata.LogsStability),
	)
}

func createDefaultConfig() component.Config {
	sc := confighttp.NewDefaultServerConfig()
	sc.NetAddr.Endpoint = "0.0.0.0:4321"
	sc.MaxRequestBodySize = 25 << 20 // PostHog's own replay limit
	// It would count from the request's headers and so cover the upload and the
	// upstream as well: a phone on a slow network got no answer to what PostHog
	// had taken, and sent it again.
	sc.WriteTimeout = 0
	return &Config{
		ServerConfig:        sc,
		UpstreamTimeout:     10 * time.Second,
		MaxTranslateBytes:   20 << 20,
		TranslateQueueSize:  10000,
		TranslateQueueBytes: 256 << 20,
		State:               StateConfig{MaxSessions: 200000, TTL: 4 * time.Hour},
	}
}

func createLogs(_ context.Context, set receiver.Settings, cfg component.Config, next consumer.Logs) (receiver.Logs, error) {
	return newReceiver(set, cfg.(*Config), next)
}
