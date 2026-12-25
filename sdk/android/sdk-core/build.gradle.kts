// The rules of the native Android SDK without Android: configuration, session, sampling, consent,
// the record pipeline, OTLP encoding, delivery, crash reports. Tested on the JVM.
plugins {
  id("org.jetbrains.kotlin.jvm")
}

kotlin {
  jvmToolchain(17)
  // A null from Java must not throw in the app's code: `Settings.of` says what is missing.
  compilerOptions { freeCompilerArgs.add("-Xno-param-assertions") }
}

dependencies {
  api(project(":replay-core"))
  api(project(":signals-core"))
  // org.json is part of the Android platform; on the JVM the tests bring their own copy.
  compileOnly("org.json:json:20250517")
  testImplementation("org.json:json:20250517")
  testImplementation("junit:junit:4.13.2")
}

// The OTLP reader of the tests is also compiled into the instrumented tests of `sdk`.
sourceSets["test"].kotlin.srcDir("src/test/shared")
