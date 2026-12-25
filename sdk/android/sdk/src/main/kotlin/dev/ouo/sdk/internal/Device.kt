package dev.ouo.sdk.internal

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Debug
import android.os.SystemClock
import dev.ouo.sdk.BuildConfig
import dev.ouo.sdk.core.Attrs
import dev.ouo.sdk.core.Clock
import dev.ouo.sdk.core.Settings
import java.util.Locale

internal const val SDK_NAME = "ouo11y-android"

internal object AndroidClock : Clock {
  override fun now(): Long = System.currentTimeMillis()

  override fun mono(): Long = SystemClock.elapsedRealtime()
}

/** What the SDK reads of the device. Everything here may do IPC: on the worker, except [processName]. */
internal class Device(private val app: Application) {
  /** The installed version: `versionName` and `versionCode`. */
  val version: Pair<String?, String?> by lazy {
    runCatching {
      @Suppress("DEPRECATION")
      val p = app.packageManager.getPackageInfo(app.packageName, 0)
      @Suppress("DEPRECATION")
      p.versionName to (if (Build.VERSION.SDK_INT >= 28) p.longVersionCode else p.versionCode.toLong()).toString()
    }.getOrDefault(null to null)
  }

  /** The resource every record is sent under. The app's attributes lose to the SDK's; no id of the device or the process (RES-3). */
  fun resource(s: Settings): Attrs {
    val a = LinkedHashMap<String, Any>(s.resource)
    a["service.name"] = s.serviceName
    a["service.version"] = s.serviceVersion ?: version.first ?: "unknown"
    a["deployment.environment.name"] = s.environment
    a["ouo.platform"] = "mobile"
    a["ouo.sdk.name"] = SDK_NAME
    a["ouo.sdk.version"] = BuildConfig.SDK_VERSION
    a["telemetry.sdk.name"] = SDK_NAME
    a["telemetry.sdk.language"] = "java"
    a["telemetry.sdk.version"] = BuildConfig.SDK_VERSION
    a["os.name"] = "Android"
    a["os.version"] = Build.VERSION.RELEASE ?: "unknown"
    a["android.os.api_level"] = Build.VERSION.SDK_INT.toString()
    a["device.model.identifier"] = Build.MODEL ?: "unknown"
    a["device.manufacturer"] = Build.MANUFACTURER ?: "unknown"
    version.second?.let { a["app.build_id"] = it }
    if (Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish") a["ouo.device.simulator"] = true
    return a
  }

  /** Locale, memory and network at the time of an error. What the device does not say is left out. */
  fun addErrorContext(a: MutableMap<String, Any>) {
    a["ouo.device.locale"] = Locale.getDefault().toLanguageTag()
    val r = Runtime.getRuntime()
    a["ouo.memory.app_bytes"] = r.totalMemory() - r.freeMemory() + Debug.getNativeHeapAllocatedSize()
    runCatching {
      val m = ActivityManager.MemoryInfo()
      (app.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(m)
      a["ouo.memory.available_bytes"] = m.availMem
    }
    network()?.let { a["network.connection.type"] = it }
  }

  private val connectivity: ConnectivityManager? by lazy { app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager }

  private fun network(): String? = try {
    val c = connectivity
    val caps = c?.getNetworkCapabilities(c.activeNetwork)
    when {
      caps == null -> "unavailable"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wired"
      else -> "unknown"
    }
  } catch (e: SecurityException) {
    // The app removed the permission from the merged manifest.
    null
  }

  /** Calls [onAvailable] when a network comes back; returns what stops it. */
  fun watchNetwork(onAvailable: () -> Unit): () -> Unit = try {
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = onAvailable()
    }
    connectivity?.registerNetworkCallback(NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), callback);
    { runCatching { connectivity?.unregisterNetworkCallback(callback) } }
  } catch (e: RuntimeException) {
    // No permission, or the app holds too many callbacks: the backoff still retries.
    ({})
  }

  companion object {
    /** This process's name without asking the system or the disk; the main process's is the package. */
    fun processName(app: Application): String = try {
      if (Build.VERSION.SDK_INT >= 28) Application.getProcessName()
      else Class.forName("android.app.ActivityThread").getDeclaredMethod("currentProcessName").invoke(null) as? String ?: app.packageName
    } catch (e: Exception) {
      app.packageName
    }
  }
}
