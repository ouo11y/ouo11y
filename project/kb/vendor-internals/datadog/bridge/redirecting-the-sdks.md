# Redirecting the Datadog SDKs

The options are in the [spec, section 2](../../../../../docs/specs/datadog-bridge.md#2-what-the-app-changes). What is not obvious:

- **Browser `proxy` as a string** sends `<proxy>?ddforward=<encodeURIComponent(path?query)>`; as a function, any URL the app builds. Requests are simple (`text/plain`, no custom header), so there is no preflight. The client token is in the forwarded query (`dd-api-key`). (observed)
- **The profiling quota check** goes through the same proxy as a GET with an extra `ddforwardSubdomain=quota`: a proxy that follows it would contact a host the request names. The SDK carries on when it fails. (source)
- **Remote configuration** ignores `proxy`; it has `remoteConfigurationProxy`. (source)
- **`replica`** sends a second copy through the same proxy with another client token. (source)
- **iOS and Android take the full URL** per feature, path included; nothing is appended. Android's trace statistics have an option of their own (`useCustomStatsEndpoint`, `/api/v0.2/stats`, msgpack, off by default). (source; iOS observed)
- **React Native differs per platform**: on iOS the wrapper appends `/api/v2/rum`, `/logs`, `/spans`, `/replay` to `customEndpoint`; on Android it passes the value on as it is. (source)
- **Flutter** passes `customEndpoint` on to the native SDKs, and to `proxy` on the web. (source)
- **Only `202` is success** for the mobile SDKs: they drop a batch answered `200` without a retry. (source)
- **Plain http on Android** needs the internal `_InternalProxy.allowClearTextHttp`: a local bridge without TLS cannot be used by an unmodified app. (source)
- **iOS asks `*.datadog.pool.ntp.org`** for the time; only `serverDateProvider` replaces it. (source)
