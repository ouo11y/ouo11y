package dev.ouo.flutter

import android.Manifest
import android.app.ActivityManager
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Debug

/**
 * What an error report carries about the device when it happens (mobile SDK spec C2), the twin of
 * the Swift `ErrorContext`. Reads `/proc`: not on the main thread.
 */
internal object ErrorContext {
  fun read(context: Context): Map<String, Any> {
    val out = HashMap<String, Any>()
    // Proportional set size: what the low memory killer counts.
    runCatching { Debug.MemoryInfo().also { Debug.getMemoryInfo(it) }.totalPss * 1024L }.getOrNull()?.takeIf { it > 0 }?.let { out["memoryFootprintBytes"] = it }
    // What the device can still give before it starts to kill apps.
    runCatching {
      val info = ActivityManager.MemoryInfo()
      (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(info)
      out["memoryAvailableBytes"] = maxOf(0L, info.availMem - info.threshold)
    }
    runCatching { networkType(context) }.getOrNull()?.let { out["networkType"] = it }
    return out
  }

  /** `network.connection.type`; null when the app does not hold ACCESS_NETWORK_STATE, which the SDK does not ask for. */
  private fun networkType(context: Context): String? {
    if (context.checkCallingOrSelfPermission(Manifest.permission.ACCESS_NETWORK_STATE) != PackageManager.PERMISSION_GRANTED) return null
    val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val c = manager.getNetworkCapabilities(manager.activeNetwork ?: return "unavailable") ?: return "unavailable"
    return when {
      c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
      c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wired"
      else -> "unknown"
    }
  }
}
