# Datadog bridge knowledge

What building the `ouodatadog` receiver taught about the SDKs, beyond the vendor research beside this folder. The SDKs were browser 7.22.0, iOS 3.24.0, Android 3.18.0, React Native 3.14.0 and Flutter (default branch, 2026-12-21). `observed` means seen in a capture of [tests/datadog-bridge](../../../../../tests/datadog-bridge/README.md), `source` read in the SDK.

| File | What it answers |
|---|---|
| [redirecting-the-sdks.md](redirecting-the-sdks.md) | Which option sends each SDK's traffic elsewhere, what cannot be redirected, and what a proxy must answer |
| [retries-and-duplicates.md](retries-and-duplicates.md) | What each SDK retries, what stays the same in a retry, and how to recognise one |
| [translation-traps.md](translation-traps.md) | What in the events is not what it looks like: views, times, ids, crashes, names |
