package com.example.teashop

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.posthog.PostHog
import com.posthog.PostHogOkHttpInterceptor
import com.posthog.logs.PostHogLogSeverity
import okhttp3.OkHttpClient
import okhttp3.Request
import kotlin.concurrent.thread

/** A column of plain views, so wireframe replay has something to map. Views are found by text in run.sh. */
abstract class ColumnActivity : Activity() {
  protected lateinit var column: LinearLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(32, 32, 32, 32)
      fitsSystemWindows = true
    }
    setContentView(column, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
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
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    label("Tea of the day: Sencha")
    column.addView(ImageView(this).apply { setImageResource(android.R.drawable.ic_menu_gallery) })
    button("Open product", R.id.open_product) { startActivity(Intent(this, ProductActivity::class.java)) }
    button("Open checkout", R.id.open_checkout) { startActivity(Intent(this, CheckoutActivity::class.java)) }
    button("Crash", R.id.crash) { throw IllegalStateException("cart is closed", IllegalArgumentException("no such cart")) }
  }
}

class ProductActivity : ColumnActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val cart = label("Cart (0)")
    button("Add to cart", R.id.add_to_cart) {
      PostHog.capture(
        "product_added",
        properties = mapOf("sku" to "TEA-001", "price" to 12.5, "quantity" to 2, "gift" to false, "tags" to listOf("tea", "green"), "shipping" to mapOf("method" to "standard")),
      )
      cart.text = "Cart (2)"
    }
    button("Zoom", R.id.zoom) {}
    button("Refresh stock", R.id.refresh_stock) {
      val host = Runtime.getRuntime().exec(arrayOf("getprop", "debug.teashop.host")).inputStream.bufferedReader().readText().trim()
      thread {
        runCatching {
          OkHttpClient.Builder().addInterceptor(PostHogOkHttpInterceptor(captureNetworkTelemetry = true)).build()
            .newCall(Request.Builder().url("$host/stock?sku=TEA-001").build()).execute().close()
        }
      }
    }
    button("Check stock", R.id.check_stock) {
      Log.i("stock", "stock loaded")
      Log.w("stock", "stock is low")
      PostHog.captureLog("stock checked", PostHogLogSeverity.INFO, mapOf("sku" to "TEA-001", "left" to 3), "4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7")
    }
  }
}

class CheckoutActivity : ColumnActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    column.addView(EditText(this).apply { hint = "Name"; id = R.id.name; isSingleLine = true })
    column.addView(CheckBox(this).apply { text = "Gift"; id = R.id.gift })
    button("Log in", R.id.log_in) { PostHog.identify("user-1001", userProperties = mapOf("plan" to "gold")) }
    button("Restore cart", R.id.restore_cart) {
      PostHog.captureException(IllegalStateException("cart could not be read", NumberFormatException("cart-42")), mapOf("cart_id" to "cart-42"))
    }
    button("Place order", R.id.place_order) { PostHog.capture("order_placed", properties = mapOf("order_id" to "order-7", "total" to 25)) }
  }
}
