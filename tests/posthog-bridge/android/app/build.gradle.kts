// -PposthogVersion picks the SDK; src/v3 and src/v4 hold the one call that differs (replay mode).
val posthogVersion = providers.gradleProperty("posthogVersion").getOrElse("4.3.13")

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "com.example.teashop"
  compileSdk = 36
  defaultConfig {
    applicationId = "com.example.teashop"
    minSdk = 26
    targetSdk = 35
    versionCode = 42
    versionName = "1.2.0"
  }
  sourceSets["main"].kotlin.srcDir("src/v${posthogVersion.substringBefore('.')}/java")
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions { jvmTarget = "17" }
}

dependencies {
  implementation("com.posthog:posthog-android:$posthogVersion")
  // Same version as the SDK, which does not export it: the app makes one request through its interceptor.
  implementation("com.squareup.okhttp3:okhttp:4.12.1")
}
