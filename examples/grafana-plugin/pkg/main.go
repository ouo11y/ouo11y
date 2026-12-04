// The ouo11y-demo-app backend. Grafana starts it and proxies
// /api/plugins/ouo11y-demo-app/resources/* to it with the signed-in user.
package main

import (
	"os"

	"github.com/grafana/grafana-plugin-sdk-go/backend/app"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	demo "github.com/ouo11y/ouo11y/examples/grafana-plugin/pkg/app"
)

func main() {
	if err := app.Manage("ouo11y-demo-app", demo.NewApp, app.ManageOpts{}); err != nil {
		log.DefaultLogger.Error("plugin backend stopped", "error", err.Error())
		os.Exit(1)
	}
}
