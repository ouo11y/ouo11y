// The Astronomy Shop app's backend: one binary, the nested datasource
// astronomy-shop-datasource (src/datasource/plugin.json). Grafana starts it and proxies
// /api/datasources/uid/astronomy-shop/resources/* to it with the signed-in user.
package main

import (
	"os"

	"github.com/grafana/grafana-plugin-sdk-go/backend/datasource"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/ouo11y/ouo11y/examples/otel-demo/astronomy-shop-app/pkg/plugin"
)

func main() {
	if err := datasource.Manage(plugin.DatasourceID, plugin.NewDatasource, datasource.ManageOpts{}); err != nil {
		log.DefaultLogger.Error("plugin backend stopped", "error", err.Error())
		os.Exit(1)
	}
}
