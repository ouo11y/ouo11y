package dev.ouo.golden

import android.os.Handler
import android.os.Looper
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/** The crash of the golden app: outside of the channel call, which would hand it to Dart. */
class MainActivity : FlutterActivity() {
  override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
    super.configureFlutterEngine(flutterEngine)
    MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "golden").setMethodCallHandler { _, result ->
      Handler(Looper.getMainLooper()).post { throw IllegalStateException("golden native crash") }
      result.success(null)
    }
  }
}
