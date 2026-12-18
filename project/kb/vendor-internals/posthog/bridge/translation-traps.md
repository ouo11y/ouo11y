# What real captures broke in the translation

Found on 2026-12-18 by reading what `ouoposthogreceiver` makes of the golden captures. Each had passed unit tests written from the spec. Expected results are now in `testdata/golden/**/translated.txt`.

| Trap | What the SDKs do | What went wrong | Rule now |
|---|---|---|---|
| Skew correction | `received_at - sent_at` is the clock error plus the request's network time | Up to 0.7 s differing per request: events changed order and moved against the recording, whose times are the device's | correct only a clock that is a minute or more wrong |
| Same-document navigation | `$prev_pageview_pathname` is set only for a later page view of the same page load | "The window already had a page view" marked every full page load as same-document, since `$window_id` survives it | read the property |
| Replay segment index | the first chunks of a stream can come without a full snapshot (Meta and DOM events first) | a second segment opened at sequence 1 | segment 0 until the first keyframe chunk |
| Crash time | posthog-ios stamps a crash in whole seconds, rounded down | a crash in the first second of a session was before its start, and the session never counted as crashed | clamp to the start |
| `$elements_chain` | attribute names can hold `@`, `:` and `.` (`attr__@click.prevent`); values are not escaped for backslashes; iOS puts the text of the view in it, typed text included | a value could be read as a tag and reach the selector | parse names strictly, cut the tag at the first separator, stop at the first element that does not end cleanly |
| `mechanism.type` | `generic` for a thrown error, a rejection and a manual capture; only `handled` differs | every rejection was labelled a thrown error | no source when it is not known |
