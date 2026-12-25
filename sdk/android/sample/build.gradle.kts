// The golden app of tests/e2e/mobile-conformance, a sample of the SDK in a plain app, and the
// overhead benchmark: the flavour `without` is the same app with no SDK in it.
plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "dev.ouo.sample"
  compileSdk = 35
  buildToolsVersion = "35.0.0"
  defaultConfig {
    applicationId = "dev.ouo.sample"
    minSdk = 24
    targetSdk = 35
    versionCode = 7
    versionName = "1.0"
  }
  flavorDimensions += "ouo"
  productFlavors {
    create("with") { dimension = "ouo" }
    create("without") {
      dimension = "ouo"
      applicationIdSuffix = ".without"
    }
  }
  buildTypes {
    release {
      // Minified like a store build: what R8 breaks shows here.
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
      signingConfig = signingConfigs.getByName("debug")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions {
    jvmTarget = "17"
  }
}

dependencies {
  "withImplementation"(project(":sdk"))
  implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
