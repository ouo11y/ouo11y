# Traps in the events

**Views**

- A view is sent again on every change; `_dd.document_version` orders the states. In a request the views come last, after what happened in them. (observed)
- iOS and Android send **`view_update` by default** (40 in one journey): only what changed, without the view's name, the service or the app version. The first state and every tenth are full. The browser does so only with `betaEnableViewUpdates`. (observed on iOS, source on Android)
- In a multi-page site the last state of a view is `is_active: true`, in an exit beacon: the page never says that it ended. (observed)
- After a crash the next launch sends the old view once more, `crash.count: 1`, with a `date` just before the crash instead of the view's start. (observed)
- iOS makes up the views `ApplicationLaunch` and `Background`; they are no screens. Going to the background ends a view, coming back starts one with a new id in the same session. (observed)

**Crashes and hangs**

- Crashes, native crashes and fatal hangs arrive with the next launch, after that launch's own session has started, under the old session's id. (observed on iOS)
- A fatal hang on iOS has `is_crash: true` and `category: App Hang`, no `freeze.duration`; a recovered one has the duration and `is_crash: false`. (observed)
- An iOS `NSException` is reported as `SIGABRT (#0)`: its name is only in the message. (observed)
- `binary_images[].path` and `error.meta.path` name the macOS user in a simulator build. Clean fixtures. (observed)

**Ids and times**

- Browser trace ids are 64-bit decimals; in `traceparent` they are padded with zeros. iOS RUM has 32 hex digits for the trace but a decimal `span_id`; spans of the tracing feature are hex, with the high half in `meta._dd.p.tid`. (observed)
- The browser writes its clock into `batch_time`; nothing tells a mobile clock, but those SDKs correct their dates with NTP already. (observed, source)
- Log dates are text on mobile and a number in the browser. (observed)
- Mobile segments have no `index_in_view`. (observed on iOS, source on Android)

**App start**: iOS sends no `application_start` action any more but a vital, `app_launch` with `app_launch_metric: ttid`. (observed)

**Privacy**

- The browser's action names come from the element's text unless `_dd.action.name_source` is `custom_attribute`.
- Flutter writes the element's text in parentheses behind the widget's class.
- React Native names an element by its accessibility label.
- A failed request's log carries the server's answer as its "stack".
