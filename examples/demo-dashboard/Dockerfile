# Grafana with the Tendlo demo app baked in: the public demo for the website (README.md).
#
#   npm run build -w examples/demo-dashboard      # dist/: the app, its datasource, the JSON fixtures
#   docker build -t ouo11y-demo-grafana:local examples/demo-dashboard
#   docker run --rm -p 3300:3000 ouo11y-demo-grafana:local    # http://localhost:3300
#
# Read-only by design: anonymous visitors are Viewers (Explore allowed, nothing can be saved),
# there is no login form and no admin user to log in as. All data is in the plugin's JSON.
FROM grafana/grafana:13.2.5

# The plugins go to /var/lib/grafana-plugins, not /var/lib/grafana/plugins, so a data volume on
# /var/lib/grafana cannot hide them.
COPY --chown=472:0 dist /var/lib/grafana-plugins/ouo11y-tendlo-app
COPY --chown=472:0 provisioning /etc/grafana/provisioning

ENV GF_PATHS_PLUGINS=/var/lib/grafana-plugins \
    GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=ouo11y-tendlo-app,ouo11y-tendlo-datasource \
    GF_AUTH_ANONYMOUS_ENABLED=true \
    GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer \
    GF_AUTH_ANONYMOUS_HIDE_VERSION=true \
    GF_AUTH_DISABLE_LOGIN_FORM=true \
    GF_AUTH_BASIC_ENABLED=false \
    GF_USERS_VIEWERS_CAN_EDIT=true \
    GF_USERS_HOME_PAGE=/a/ouo11y-tendlo-app/overview \
    GF_USERS_DEFAULT_THEME=dark \
    GF_NEWS_NEWS_FEED_ENABLED=false \
    GF_ANALYTICS_REPORTING_ENABLED=false \
    GF_ANALYTICS_CHECK_FOR_UPDATES=false \
    GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false \
    GF_DATE_FORMATS_DEFAULT_TIMEZONE=Europe/Berlin \
    GF_SERVER_ENABLE_GZIP=true
