package dev.ouo.golden

import android.os.Handler
import android.os.Looper
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

/** The crash of the golden app: outside of the channel call, which would hand it to Dart. */
class MainActivity : FlutterActivity() {
  override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
    super.configureFlutterEngine(flutterEngine)
    MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "golden").setMethodCallHandler { call, result ->
      Handler(Looper.getMainLooper()).post {
        File(call.arguments as String).writeText(System.currentTimeMillis().toString())
        throw IllegalStateException("golden native crash")
      }
      result.success(null)
    }
  }
}
