// The Android capture app (tests/datadog-bridge/README.md). Gradle and plugin versions follow sdk/android.
pluginManagement {
  repositories {
    google()
    mavenCentral()
    gradlePluginPortal()
  }
}
dependencyResolutionManagement {
  repositories {
    google()
    mavenCentral()
  }
}
rootProject.name = "datadog-capture"
include(":app")
