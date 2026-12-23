package dev.ouo.flutter

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class OwnershipTest {
  private class Engine(override var hasScreen: Boolean = true) : EngineClient {
    var told = 0

    override fun ownershipAvailable() {
      told++
    }
  }

  private val o = Ownership()

  @Test
  fun `the first engine with a screen owns and a hot restart keeps it`() {
    val a = Engine()
    val b = Engine()
    assertEquals(Ownership.Answer.Granted(true), o.attach(a))
    assertSame(Ownership.Answer.OtherEngine, o.attach(b))
    a.hasScreen = false
    assertEquals(Ownership.Answer.Granted(false), o.attach(a))
    assertEquals(0, b.told)
  }

  @Test
  fun `a release tells the waiting engines that have a screen`() {
    val a = Engine()
    val b = Engine()
    val headless = Engine(false)
    o.attach(a)
    o.attach(b)
    assertSame(Ownership.Answer.OtherEngine, o.attach(headless))
    o.release(a)
    assertEquals(listOf(0, 1, 0), listOf(a.told, b.told, headless.told))
    assertEquals(Ownership.Answer.Granted(false), o.attach(b))
    o.release(a)
    assertSame(b, o.owner)
  }

  @Test
  fun `a headless engine is refused until its screen arrives`() {
    val a = Engine(false)
    o.screenArrived(a)
    assertEquals(0, a.told)
    assertSame(Ownership.Answer.Headless, o.attach(a))
    a.hasScreen = true
    o.screenArrived(a)
    assertEquals(1, a.told)
    assertEquals(Ownership.Answer.Granted(true), o.attach(a))
    o.screenArrived(a)
    assertEquals(1, a.told)
  }
}
