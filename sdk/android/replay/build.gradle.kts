// The Android capture: window discovery, PixelCopy into RGB_565, the view walk and its masks,
// touches, and the recorder that drives replay-core.
plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "dev.ouo.replay"
  compileSdk = 35
  buildToolsVersion = "35.0.0"
  defaultConfig {
    minSdk = 24
    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
  }
  // Without one the test app targets minSdk and the system shows its "built for an older version" dialog.
  testOptions.targetSdk = 35
  sourceSets["androidTest"].kotlin.srcDir("src/androidTest/shared")
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions {
    jvmTarget = "17"
  }
}

dependencies {
  api(project(":replay-core"))
  implementation(project(":replay-sentry-core"))
  androidTestImplementation("androidx.test:core:1.6.1")
  androidTestImplementation("androidx.test:runner:1.6.2")
  androidTestImplementation("androidx.test.ext:junit:1.2.1")
  androidTestImplementation("junit:junit:4.13.2")
}
