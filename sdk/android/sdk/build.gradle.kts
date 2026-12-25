// `ouo11y-android`, the artifact an app adds (ADR-0033): the entry point `Ouo`, the Android hooks,
// and the sources of every module beside it, compiled into one AAR so an app has one dependency.
// OkHttp, AndroidX Fragment and Navigation, Compose and the OpenTelemetry API are compileOnly: the
// SDK works with them when the app has them and never brings them.
plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
  id("maven-publish")
  signing
}

val sdkVersion = rootProject.file("version.txt").readText().trim()

android {
  namespace = "dev.ouo.sdk"
  compileSdk = 35
  buildToolsVersion = "35.0.0"
  defaultConfig {
    minSdk = 24
    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    consumerProguardFiles("consumer-rules.pro")
    buildConfigField("String", "SDK_VERSION", "\"$sdkVersion\"")
  }
  // The test APK behaves as an app built today does; without it the target is minSdk, and Android warns over it.
  testOptions {
    targetSdk = 35
  }
  buildFeatures {
    buildConfig = true
  }
  sourceSets["main"].kotlin.srcDirs(
    "../replay-core/src/main/kotlin",
    "../replay-sentry-core/src/main/kotlin",
    "../replay-sentry-core/src/main/upstream",
    "../replay/src/main/kotlin",
    "../signals-core/src/main/kotlin",
    "../signals/src/main/kotlin",
    "../sdk-core/src/main/kotlin",
  )
  sourceSets["androidTest"].kotlin.srcDirs("../sdk-core/src/test/shared", "../replay/src/androidTest/shared")
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions {
    jvmTarget = "17"
    // A null from Java must not throw in the app's code: the guard inside deals with it.
    freeCompilerArgs += listOf("-Xno-param-assertions")
  }
  publishing {
    singleVariant("release") { withSourcesJar() }
  }
}

// The licence and the notices of the code taken from others travel in the AAR, under a path no other
// library uses: two files of one name fail an app's build.
val notices = tasks.register<Copy>("notices") {
  from(rootProject.file("LICENSE"), rootProject.file("NOTICE"))
  into(layout.buildDirectory.dir("notices/META-INF/ouo11y-android"))
}
android.sourceSets["main"].resources.srcDir(layout.buildDirectory.dir("notices"))
tasks.matching { it.name.matches(Regex("process.*JavaRes")) || it.name.endsWith("SourcesJar", ignoreCase = true) }.configureEach { dependsOn(notices) }

dependencies {
  compileOnly("com.squareup.okhttp3:okhttp:4.12.0")
  compileOnly("androidx.fragment:fragment:1.8.5")
  compileOnly("androidx.navigation:navigation-runtime:2.8.5")
  compileOnly("androidx.compose.ui:ui:1.7.6")
  compileOnly("io.opentelemetry:opentelemetry-api:1.50.0")

  androidTestImplementation("androidx.test:core:1.6.1")
  androidTestImplementation("androidx.test:runner:1.6.2")
  androidTestImplementation("androidx.test.ext:junit:1.2.1")
  androidTestImplementation("junit:junit:4.13.2")
  androidTestImplementation("com.squareup.okhttp3:okhttp:4.12.0")
  androidTestImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
  androidTestImplementation("androidx.fragment:fragment:1.8.5")
  androidTestImplementation("io.opentelemetry:opentelemetry-api:1.50.0")
  androidTestImplementation("androidx.activity:activity-compose:1.9.3")
  androidTestImplementation("androidx.compose.foundation:foundation:1.7.6")
  androidTestImplementation("androidx.compose.material3:material3:1.3.1")
  androidTestImplementation("com.google.android.material:material:1.12.0")
}

// The tests have composables; the SDK has none, so its own code is compiled without the plugin.
configurations.matching { it.name == "kotlinCompilerPluginClasspathDebugAndroidTest" }.configureEach {
  project.dependencies.add(name, "org.jetbrains.kotlin:kotlin-compose-compiler-plugin-embeddable:2.1.20")
}

// Maven Central (docs/releasing.md): `publishReleasePublicationToStagingRepository` writes a signed
// repository layout to build/staging, which .github/workflows/release-android.yml uploads. Without
// a key the files are unsigned, for a dry run.
val docsJar = tasks.register<Jar>("docsJar") {
  // Central asks for a javadoc jar and takes any content.
  archiveClassifier = "javadoc"
  from(rootProject.file("README.md"))
}

publishing {
  repositories {
    maven {
      name = "staging"
      url = uri(layout.buildDirectory.dir("staging"))
    }
  }
  publications {
    register<MavenPublication>("release") {
      groupId = providers.gradleProperty("ouoGroup").getOrElse("io.github.ouo11y")
      artifactId = "ouo11y-android"
      version = sdkVersion
      afterEvaluate { from(components["release"]) }
      artifact(docsJar)
      pom {
        name = "ouo11y Android SDK"
        description = "OpenTelemetry-native real user monitoring for Android: sessions, crashes, vitals, traces and masked session replay"
        url = "https://github.com/ouo11y/ouo11y"
        licenses {
          license {
            name = "Apache-2.0"
            url = "https://www.apache.org/licenses/LICENSE-2.0.txt"
          }
        }
        developers {
          developer {
            id = "ouo11y"
            name = "the ouo authors"
            url = "https://github.com/ouo11y"
          }
        }
        scm {
          url = "https://github.com/ouo11y/ouo11y"
          connection = "scm:git:https://github.com/ouo11y/ouo11y.git"
          developerConnection = "scm:git:https://github.com/ouo11y/ouo11y.git"
        }
      }
    }
  }
}

signing {
  val key = providers.environmentVariable("OUO_MAVEN_SIGNING_KEY").orNull
  isRequired = !key.isNullOrEmpty()
  if (!key.isNullOrEmpty()) {
    useInMemoryPgpKeys(key, providers.environmentVariable("OUO_MAVEN_SIGNING_PASSWORD").orNull)
    sign(publishing.publications["release"])
  }
}
