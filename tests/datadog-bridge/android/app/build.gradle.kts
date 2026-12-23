// -PdatadogVersion picks the SDK.
val datadogVersion = providers.gradleProperty("datadogVersion").getOrElse("3.18.0")

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "com.example.teashop"
  compileSdk = 36
  ndkVersion = "27.1.12297006"
  defaultConfig {
    applicationId = "com.example.teashop"
    minSdk = 26
    targetSdk = 35
    versionCode = 42
    versionName = "1.2.0"
    ndk { abiFilters += "arm64-v8a" }
  }
  externalNativeBuild { cmake { path = file("src/main/cpp/CMakeLists.txt") } }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions { jvmTarget = "17" }
}

dependencies {
  for (module in listOf("core", "rum", "logs", "trace", "okhttp", "session-replay", "ndk")) {
    implementation("com.datadoghq:dd-sdk-android-$module:$datadogVersion")
  }
  implementation("com.squareup.okhttp3:okhttp:4.12.1") // the SDK's own version, which it does not export
}
