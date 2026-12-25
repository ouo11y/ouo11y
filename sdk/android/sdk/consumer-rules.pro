# The optional libraries (compileOnly): an app without them has no such classes.
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn androidx.fragment.app.**
-dontwarn androidx.navigation.**
-dontwarn androidx.compose.**
-dontwarn io.opentelemetry.**
# Line numbers, so a retraced stack says where. The app's own rules decide about file names.
-keepattributes LineNumberTable,SourceFile
# Compose masking knows its elements by class name and reads these members by reflection. Anything it
# does not recognise is masked, so a missing rule hides too much, never too little.
-keepnames class androidx.compose.ui.platform.AndroidComposeView
-keepnames class androidx.compose.** extends androidx.compose.ui.node.ModifierNodeElement
-keepnames class androidx.compose.** implements androidx.compose.ui.draw.DrawModifier
-keepnames class androidx.compose.material.**, androidx.compose.material3.**, androidx.compose.foundation.text.**
-keepclassmembers class androidx.compose.ui.node.LayoutNode { *** getZSortedChildren(); android.view.View getInteropView(); }
-keep,allowshrinking class androidx.compose.foundation.lazy.layout.LazyLayoutItemAnimator { java.util.List disappearingItems; }
-keepclassmembers class androidx.compose.foundation.lazy.layout.LazyLayoutItemAnimator$* { androidx.compose.foundation.lazy.layout.LazyLayoutItemAnimator *; }
# Views outside these libraries that draw by themselves are covered: their names say which are which.
-keepnames class androidx.** extends android.view.View
-keepnames class com.google.android.material.** extends android.view.View
-keepclassmembers class * extends androidx.compose.ui.node.ModifierNodeElement { *** create(); }
# Platform classes newer than the app's compileSdk: used behind a version check.
-dontwarn android.app.ApplicationStartInfo
-dontwarn android.app.ApplicationStartInfo$*
-dontwarn android.app.ApplicationExitInfo
