package dev.ouo.sample

import android.app.Activity
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.BaseAdapter
import android.widget.ListView
import android.widget.TextView

/** A box that changes colour twice a second, so replay has something to record on a still screen. */
abstract class PulseActivity(private val layout: Int) : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private var step = 0
  private val pulse = object : Runnable {
    override fun run() {
      findViewById<View>(R.id.pulse)?.setBackgroundColor(COLORS[step++ % COLORS.size])
      main.postDelayed(this, 500)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(layout)
    // Resource names cannot hold the dashes the contract's labels have.
    for ((id, name) in LABELS) findViewById<View>(id)?.let { telemetry.label(it, name) }
  }

  override fun onResume() {
    super.onResume()
    main.post(pulse)
  }

  override fun onPause() {
    main.removeCallbacks(pulse)
    super.onPause()
  }

  protected fun open(next: Class<*>) = startActivity(Intent(this, next))

  private companion object {
    /** Five: two would repeat every second, as often as replay looks, and a still screen would seem not to change. */
    val COLORS = intArrayOf(Color.rgb(230, 90, 40), Color.rgb(40, 110, 230), Color.rgb(40, 170, 90), Color.rgb(150, 60, 200), Color.rgb(240, 200, 40))
    val LABELS = mapOf(R.id.open_products to "open-products", R.id.product_1 to "product-1", R.id.cart_items to "cart-items", R.id.finish to "finish")
  }
}

class HomeActivity : PulseActivity(R.layout.home) {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    findViewById<View>(R.id.open_products).setOnClickListener { open(ProductsActivity::class.java) }
    // A web view needs a provider the emulator image may not have.
    runCatching { findViewById<ViewGroup>(R.id.web).addView(WebView(this).apply { loadData("<h1>golden web text</h1>", "text/html", "utf-8") }) }
    val main = Handler(Looper.getMainLooper())
    main.postDelayed({ telemetry.fullyDisplayed() }, 300)
    val scenario = sample.launch.takeIf { !it.relaunch }?.scenario
    if (savedInstanceState == null && (scenario == "hang" || scenario == "kill")) main.postDelayed({ open(CartActivity::class.java) }, 1_000)
  }
}

class ProductsActivity : PulseActivity(R.layout.products) {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    findViewById<View>(R.id.product_1).setOnLongClickListener {
      open(CartActivity::class.java)
      true
    }
  }
}

class CartActivity : PulseActivity(R.layout.cart) {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    findViewById<View>(R.id.finish).setOnClickListener { sample.finish() }
    if (sample.launch.scenario == "hang" && !sample.launch.relaunch) Handler(Looper.getMainLooper()).postDelayed({ Thread.sleep(3_000) }, 2_000)
    // The system's own warning cannot be sent to a foreground process by adb on every version.
    if (sample.launch.scenario == "kill" && !sample.launch.relaunch) {
      Handler(Looper.getMainLooper()).postDelayed({ @Suppress("DEPRECATION") sample.onTrimMemory(android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) }, 6_000)
    }
  }
}

/** Long list with cheap rows: the frame-time benchmark scrolls it. */
class ScrollActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(ListView(this).apply {
      adapter = object : BaseAdapter() {
        override fun getCount() = 10_000

        override fun getItem(i: Int) = i

        override fun getItemId(i: Int) = i.toLong()

        override fun getView(i: Int, old: View?, parent: ViewGroup): View = ((old as? TextView) ?: TextView(this@ScrollActivity).apply {
          setPadding(40, 40, 40, 40)
          textSize = 18f
        }).apply { text = "Row $i of the list" }
      }
    })
  }
}

/** Starts the process in the background, as a push would: no session may begin. */
class PushReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {}
}

/** The same Application in a second process. */
class OtherProcessService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null
}
