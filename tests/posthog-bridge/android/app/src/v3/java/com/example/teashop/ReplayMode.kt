package com.example.teashop

import com.posthog.android.replay.PostHogSessionReplayConfig

/** 3.x records wireframes unless `screenshot` is set. */
fun PostHogSessionReplayConfig.setMode(mode: String) {
  screenshot = mode == "screenshot"
}
