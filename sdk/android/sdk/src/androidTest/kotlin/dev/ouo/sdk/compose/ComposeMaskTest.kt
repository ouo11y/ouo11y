package dev.ouo.sdk.compose

import android.app.Activity
import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.ouo.replay.OuoReplay
import dev.ouo.replay.OuoReplayConfig
import dev.ouo.replay.ReplayLab
import dev.ouo.replay.ReplayLab.Companion.BLOCKS
import dev.ouo.replay.ReplayLab.Companion.assertHidden
import dev.ouo.replay.ReplayLab.Companion.assertSeen
import dev.ouo.replay.ReplayLab.Companion.showing
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

class ComposeActivity : ComponentActivity()

private val Secret = Color.Magenta
private val style = TextStyle(color = Secret, fontSize = 32.sp)

@Composable
private fun SecretText(modifier: Modifier = Modifier) = Text(BLOCKS, modifier, style = style)

class MaterialActivity : android.app.Activity() {
  lateinit var root: android.widget.FrameLayout

  override fun onCreate(savedInstanceState: android.os.Bundle?) {
    super.onCreate(savedInstanceState)
    root = android.widget.FrameLayout(this).apply { setBackgroundColor(android.graphics.Color.BLUE) }
    setContentView(root)
  }
}

/**
 * What the replay shows of a Compose screen, pixel by pixel: every secret is magenta, so one magenta
 * pixel in any frame is a leak; what is blue or green is decoration and must stay visible, or the
 * whole screen was masked and the test proves nothing.
 */
@OptIn(ExperimentalMaterial3Api::class)
@RunWith(AndroidJUnit4::class)
class ComposeMaskTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()

  @Before
  fun install() = ComposeIntegration.install()

  @After
  fun stop() = OuoReplay.stop()

  private fun <T> screen(content: @Composable () -> Unit, block: (Activity) -> T): T =
    ActivityScenario.launch(ComposeActivity::class.java).use { s ->
      var a: ComposeActivity? = null
      s.onActivity {
        a = it
        it.setContent { Box(Modifier.fillMaxSize().background(Color.Blue)) { content() } }
      }
      ReplayLab.awaitShown(a!!)
      block(a!!)
    }

  private fun shots(content: @Composable () -> Unit, color: Color, ms: Long = 500, configure: (OuoReplayConfig) -> OuoReplayConfig = { it }): List<ReplayLab.Shot> =
    screen(content) { ReplayLab(configure = configure).record(it, ms, showing(color.toArgb())) }

  private fun hiddenButNotTheScreen(ms: Long = 500, configure: (OuoReplayConfig) -> OuoReplayConfig = { it }, content: @Composable () -> Unit) {
    val s = shots(content, Color.Blue, ms, configure)
    assertHidden(s)
    assertSeen(s, android.graphics.Color.BLUE, "the background")
    assertEquals(0, OuoReplay.diagnostics()["replay.compose_failures"] ?: 0)
  }

  @Test
  fun textIsMaskedLineByLineAndUnmaskedOnRequest() {
    hiddenButNotTheScreen { Column { SecretText(); SecretText(Modifier.fillMaxWidth().padding(20.dp)); Button({}) { SecretText() } } }
    assertSeen(shots({ SecretText(Modifier.ouoUnmask()) }, Secret), android.graphics.Color.MAGENTA, "unmasked text")
    assertSeen(shots({ SecretText() }, Secret) { it.copy(maskText = false) }, android.graphics.Color.MAGENTA, "text with maskText off")
  }

  /** Compose 1.7 answers with the lines of a layout at density 1 for such text. */
  @Test
  fun textWithoutAFontSizeIsCoveredWhole() {
    hiddenButNotTheScreen { Column { Text(BLOCKS, color = Secret); BasicText(BLOCKS, style = TextStyle(color = Secret)); Text(BLOCKS + "\n" + BLOCKS, Modifier.fillMaxWidth(), color = Secret) } }
    assertSeen(shots({ Text(BLOCKS, color = Secret) }, Secret) { it.copy(maskText = false) }, android.graphics.Color.MAGENTA, "small text")
  }

  @Test
  fun aMaskWinsWhateverTheOptionsAndTheSemantics() {
    val off = { c: OuoReplayConfig -> c.copy(maskText = false, maskInputs = false, maskImages = false) }
    hiddenButNotTheScreen(configure = off) {
      Column(Modifier.ouoUnmask()) {
        Box(Modifier.size(80.dp).ouoMask().background(Secret))
        Box(Modifier.ouoMask().clearAndSetSemantics {}) { SecretText() }
      }
    }
  }

  @Test
  fun textWithoutSemanticsIsMasked() = hiddenButNotTheScreen { SecretText(Modifier.clearAndSetSemantics {}) }

  /** The marquee draws its content where the layout does not put it. */
  @Test
  fun aMarqueeIsMasked() = hiddenButNotTheScreen(ms = 3_000) {
    Row(Modifier.width(200.dp).basicMarquee(initialDelayMillis = 0)) { SecretText(); Box(Modifier.size(300.dp, 20.dp)); SecretText() }
  }

  @Test
  fun textInASelectionContainerKeepsTheScreenVisible() = hiddenButNotTheScreen { SelectionContainer { Column(Modifier.fillMaxSize()) { SecretText() } } }

  @Test
  fun inputsAndPasswords() {
    val content: @Composable () -> Unit = {
      Column {
        BasicTextField(BLOCKS, {}, textStyle = style)
        TextField(BLOCKS, {}, textStyle = style, label = { SecretText() })
      }
    }
    hiddenButNotTheScreen(content = content)
    hiddenButNotTheScreen(configure = { it.copy(maskText = false) }, content = content)
    // A password stays hidden with every option off, and after "show password".
    hiddenButNotTheScreen(ms = 3_000, configure = { it.copy(maskText = false, maskInputs = false, maskImages = false) }) {
      var shown by remember { mutableStateOf(false) }
      LaunchedEffect(Unit) {
        kotlinx.coroutines.delay(2_500)
        shown = true
      }
      BasicTextField(BLOCKS, {}, textStyle = style, visualTransformation = if (shown) VisualTransformation.None else PasswordVisualTransformation('\u2588'))
    }
  }

  @Test
  fun imagesAndHostedViews() = hiddenButNotTheScreen {
    val bitmap = remember { Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888).apply { eraseColor(android.graphics.Color.MAGENTA) }.asImageBitmap() }
    Column {
      Image(bitmap, null)
      Image(bitmap, "a picture")
      AndroidView({ c -> TextView(c).apply { text = BLOCKS; textSize = 32f; setTextColor(android.graphics.Color.MAGENTA) } })
    }
  }

  @Test
  fun aDrawingThatMayHoldContentIsMasked() = hiddenButNotTheScreen {
    val measurer = rememberTextMeasurer()
    val bitmap = remember { Bitmap.createBitmap(100, 100, Bitmap.Config.ARGB_8888).apply { eraseColor(android.graphics.Color.MAGENTA) }.asImageBitmap() }
    Column {
      Canvas(Modifier.size(200.dp, 60.dp)) { drawText(measurer, BLOCKS, style = style) }
      Canvas(Modifier.size(100.dp)) { drawImage(bitmap) }
      Canvas(Modifier.size(100.dp)) { for (i in 0 until 40) drawRect(Secret, Offset(i % 8 * 20f, i / 8 * 20f), Size(18f, 18f)) }
      Box(Modifier.size(100.dp).drawWithCache { onDrawBehind { drawRect(Secret) } })
    }
  }

  @Test
  fun aDrawingTheAppCallsDecorationIsShownAndWhatIsInItStaysMasked() {
    val s = shots({ Box(Modifier.size(300.dp).ouoDecoration().drawBehind { drawRect(Color.Green) }) { SecretText() } }, Color.Green)
    assertHidden(s)
    assertSeen(s, android.graphics.Color.GREEN, "the decoration")
  }

  /** Material's drawer keeps a scrim over the whole screen: it must not turn the whole replay black. */
  @Test
  fun materialsOwnDrawingsAreShown() = hiddenButNotTheScreen {
    ModalNavigationDrawer({ SecretText() }) {
      Column {
        SecretText()
        HorizontalDivider()
        Switch(true, {})
        CircularProgressIndicator({ 0.4f })
      }
    }
  }

  @Test
  fun aLazyListThatScrollsNeverLeaks() = hiddenButNotTheScreen(ms = 6_000) {
    val state = rememberLazyListState()
    LaunchedEffect(Unit) { repeat(12) { state.animateScrollBy(if (it % 3 == 2) -1_500f else 2_000f) } }
    LazyColumn(state = state) { items(400) { i -> SecretText(Modifier.padding(top = (8 + i % 5 * 6).dp)) } }
  }

  @Test
  fun aScrollingColumnNeverLeaks() = hiddenButNotTheScreen(ms = 6_000) {
    val state = rememberScrollState()
    LaunchedEffect(Unit) { repeat(12) { state.animateScrollBy(if (it % 3 == 2) -1_500f else 2_000f) } }
    Column(Modifier.verticalScroll(state)) { repeat(150) { i -> SecretText(Modifier.padding(top = (8 + i % 5 * 6).dp)) } }
  }

  /** Placement, layer and recomposition, each moving text on every frame. */
  @Test
  fun animatedTextNeverLeaks() = hiddenButNotTheScreen(ms = 6_000) {
    var t by remember { mutableLongStateOf(0L) }
    // Rests a third of the time, so that frames are taken.
    LaunchedEffect(Unit) { while (true) withFrameMillis { if (it % 1_500 < 1_000) t = it } }
    SecretText(Modifier.offset { IntOffset((t % 700).toInt(), 100) })
    SecretText(Modifier.graphicsLayer { translationY = 300f + t % 500; rotationZ = t % 360 / 1f })
    SecretText(Modifier.padding(top = (300 + t % 100).toInt().dp))
  }

  @Test
  fun dialogsPopupsMenusAndSheets() {
    val body: @Composable () -> Unit = {
      Column(Modifier.background(Color.Green).padding(30.dp)) {
        SecretText()
        Box(Modifier.size(80.dp))
      }
    }
    val windows: Map<String, @Composable () -> Unit> = mapOf(
      "dialog" to { Dialog({}) { body() } },
      "popup" to { Popup { body() } },
      "menu" to { DropdownMenu(true, {}) { body() } },
      "sheet" to { ModalBottomSheet({}) { body() } },
    )
    for ((name, window) in windows) {
      val s = shots(window, Color.Green, 1_500)
      assertHidden(s)
      assertSeen(s, android.graphics.Color.GREEN, "the $name")
    }
  }

  private fun composeView(v: View): View? =
    if (ComposeMasks().isComposeView(v)) v else (v as? ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { composeView(g.getChildAt(it)) } }

  @Test
  fun aTapIsNamedByWhatTheAppCalledItNeverByItsText() = screen({
    Column {
      Button({}, Modifier.height(100.dp).ouoLabel("pay")) { Text("secret 1") }
      Button({}, Modifier.height(100.dp).testTag("cancel")) { Text("secret 2") }
      Button({}, Modifier.height(100.dp)) { Box(Modifier.size(40.dp).semantics { contentDescription = "Settings" }) }
      Box(Modifier.size(100.dp).clickable {}) { Text("secret 3") }
    }
  }) { a ->
    instrumentation.runOnMainSync {
      val view = composeView(a.window.decorView)!!
      val d = view.resources.displayMetrics.density
      fun at(row: Int) = composeTapTarget(view, 45 * d, (row * 100 + 50) * d)!!
      assertEquals(listOf("pay", "Button", "pay"), at(0).let { listOf(it.label, it.viewType, it.path) })
      assertEquals("cancel", at(1).label)
      assertEquals("Settings", at(2).label)
      assertNull(at(3).label)
      assertEquals("Clickable", at(3).viewType)
      assertEquals(at(0).key, at(0).key)
      assertNotEquals(at(0).key, at(1).key)
      assertTrue((0..3).none { at(it).toString().contains("secret") })
      assertNull(composeTapTarget(a.window.decorView, 10f, 10f))
    }
  }

  /** An item that `animateItem` fades out is drawn after it left the layout. */
  @Test
  fun aRemovedLazyItem() {
    val list = mutableStateOf(listOf(1, 2, 3))
    screen({
      LazyColumn(Modifier.fillMaxSize()) {
        items(list.value, key = { it }) { Row(Modifier.animateItem(fadeOutSpec = tween(4_000))) { SecretText() } }
        item { Box(Modifier.size(80.dp).background(Color.Green)) }
      }
    }) { a ->
      val lab = ReplayLab()
      lab.start(a)
      Thread.sleep(700)
      instrumentation.runOnMainSync { list.value = listOf(3) }
      Thread.sleep(5_500)
      val s = lab.finish(ReplayLab.showing(android.graphics.Color.GREEN))
      assertHidden(s)
      assertSeen(s, android.graphics.Color.GREEN, "the list at rest")
    }
  }

  /** The text of a Material chip is laid out by a drawable, not by the view. */
  @Test
  fun aMaterialChip() = ActivityScenario.launch(MaterialActivity::class.java).use { s ->
    lateinit var a: MaterialActivity
    s.onActivity {
      a = it
      val chip = com.google.android.material.chip.Chip(it).apply {
        text = ReplayLab.BLOCKS
        textSize = 40f
        setTextColor(ReplayLab.SECRET)
      }
      it.root.addView(chip, android.widget.FrameLayout.LayoutParams(-2, -2))
    }
    ReplayLab.awaitShown(a)
    assertHidden(ReplayLab().record(a, 800))
  }
}
