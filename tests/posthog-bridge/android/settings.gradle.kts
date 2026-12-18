// The Android capture app (tests/posthog-bridge/README.md). Gradle and plugin versions follow sdk/android.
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
rootProject.name = "posthog-capture"
include(":app")
