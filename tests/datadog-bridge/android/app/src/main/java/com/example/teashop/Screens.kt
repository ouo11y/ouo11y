package com.example.teashop

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.datadog.android.Datadog
import com.datadog.android.log.Logger
import com.datadog.android.okhttp.DatadogEventListener
import com.datadog.android.okhttp.DatadogInterceptor
import com.datadog.android.rum.ExperimentalRumApi
import com.datadog.android.rum.GlobalRumMonitor
import com.datadog.android.rum.RumActionType
import com.datadog.android.rum.RumErrorSource
import com.datadog.android.rum.operations.FailureReason
import com.datadog.android.trace.GlobalDatadogTracer
import com.datadog.android.trace.TraceContextInjection
import okhttp3.OkHttpClient
import okhttp3.Request
import kotlin.concurrent.thread

private val rum get() = GlobalRumMonitor.get()
private val http by lazy {
  OkHttpClient.Builder()
    .addInterceptor(
      DatadogInterceptor.Builder(listOf("127.0.0.1"))
        .setTraceSampleRate(100f)
        .setTraceContextInjection(TraceContextInjection.ALL)
        .build(),
    )
    .eventListenerFactory(DatadogEventListener.Factory())
    .build()
}

private fun request(url: String) = thread { runCatching { http.newCall(Request.Builder().url(url).build()).execute().use { it.body?.string() } } }

private val shop by lazy { property("shop", "http://127.0.0.1:4821") }

/** A scrolling column of plain views, so replay has something to map. Views are found by text in run.sh. */
abstract class ColumnActivity : Activity() {
  protected lateinit var column: LinearLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(32, 32, 32, 32)
    }
    setContentView(
      ScrollView(this).apply {
        fitsSystemWindows = true
        addView(column)
      },
      ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
  }

  protected fun label(text: String) = TextView(this).also { it.text = text; column.addView(it) }

  protected fun button(text: String, id: Int, action: () -> Unit) =
    Button(this).also {
      it.text = text
      it.isAllCaps = false
      it.id = id
      it.setOnClickListener { action() }
      column.addView(it)
    }
}

class HomeActivity : ColumnActivity() {
  @OptIn(ExperimentalRumApi::class)
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    label("Tea of the day: Sencha")
    column.addView(ImageView(this).apply { setImageResource(android.R.drawable.ic_menu_gallery) })
    button("Open product", R.id.open_product) { startActivity(Intent(this, ProductActivity::class.java)) }
    button("Open checkout", R.id.open_checkout) { startActivity(Intent(this, CheckoutActivity::class.java)) }
    button("End session", R.id.end_session) { rum.stopSession() }
    button("Crash", R.id.crash) { throw IllegalStateException("cart is closed", IllegalArgumentException("no such cart")) }
    button("Native crash", R.id.native_crash) { System.loadLibrary("teashop"); overflow() }
    button("Freeze", R.id.freeze) { Thread.sleep(property("freeze", "6000").toLong()) }
    column.post { rum.reportAppFullyDisplayed() }
  }

  private external fun overflow()
}

class ProductActivity : ColumnActivity() {
  private val logger by lazy { Logger.Builder().setName("stock").setNetworkInfoEnabled(true).build() }

  @OptIn(ExperimentalRumApi::class)
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val cart = label("Cart (0)")
    button("Add to cart", R.id.add_to_cart) {
      rum.addAction(
        RumActionType.CUSTOM,
        "product_added",
        mapOf("sku" to "TEA-001", "price" to 12.5, "quantity" to 2, "gift" to false, "tags" to listOf("tea", "green"), "shipping" to mapOf("method" to "standard")),
      )
      cart.text = "Cart (2)"
    }
    button("Zoom", R.id.zoom) {}
    button("Refresh stock", R.id.refresh_stock) { request("$shop/stock?sku=TEA-001") }
    button("Check stock", R.id.check_stock) {
      logger.i("stock loaded", attributes = mapOf("sku" to "TEA-001", "left" to 3))
      logger.w("stock is low", attributes = mapOf("sku" to "TEA-001"))
      logger.e("stock could not be saved", IllegalStateException("disk is full"), mapOf("sku" to "TEA-001"))
    }
    button("Brew", R.id.brew) {
      val tracer = GlobalDatadogTracer.get()
      val brew = tracer.buildSpan("tea.brew").withResourceName("sencha").withTag("grams", 5L).start()
      val boil = tracer.buildSpan("water.boil").withParentSpan(brew).start()
      Thread.sleep(1_500) // on the main thread: a long task too
      boil.finish()
      brew.finish()
    }
    for (n in 1..30) label("Review $n: a fine tea")
    rum.addFeatureFlagEvaluation("new-checkout", true)
    rum.addFeatureFlagEvaluation("price-test", "variant-b")
    column.post {
      rum.addTiming("reviews_shown")
      rum.addViewLoadingTime(overwrite = false)
    }
  }
}

class CheckoutActivity : ColumnActivity() {
  @OptIn(ExperimentalRumApi::class)
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    column.addView(EditText(this).apply { hint = "Name"; id = R.id.name; isSingleLine = true })
    column.addView(CheckBox(this).apply { text = "Gift"; id = R.id.gift })
    button("Log in", R.id.log_in) { Datadog.setUserInfo("user-1001", "Sam Sample", "sam@example.com", mapOf("plan" to "gold")) }
    button("Restore cart", R.id.restore_cart) {
      rum.addError("cart could not be read", RumErrorSource.SOURCE, IllegalStateException("cart could not be read", NumberFormatException("cart-42")), mapOf("cart_id" to "cart-42"))
    }
    button("Apply voucher", R.id.apply_voucher) {
      rum.startOperation("voucher", "voucher-1")
      request("$shop/voucher?status=500")
      rum.failOperation("voucher", "voucher-1", FailureReason.ERROR)
    }
    button("Track parcel", R.id.track_parcel) { request("http://127.0.0.1:9/parcel") } // nothing listens there
    button("Place order", R.id.place_order) {
      rum.startOperation("order", "order-7", attributes = mapOf("total" to 25))
      rum.addAction(RumActionType.CUSTOM, "order_placed", mapOf("order_id" to "order-7", "total" to 25))
      rum.succeedOperation("order", "order-7")
    }
  }
}
