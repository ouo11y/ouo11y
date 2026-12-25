package dev.ouo.sdk.core

import dev.ouo.replay.core.ProtoWriter
import dev.ouo.signals.core.Exit
import dev.ouo.signals.core.RunState
import dev.ouo.signals.core.Tombstone
import java.io.InputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The fields of AOSP's tombstone.proto; the emulator run reads a real one (project/agents/sdk-android). */
class TombstoneTest {
  private val previous = RunState(42, "c".repeat(32), 1_000)
  private val exit = Exit(42, 5, 100, 11, 9_000)

  private fun frame(rel: Long, pc: Long, name: String, file: String) =
    ProtoWriter(64).varint(1, rel).varint(2, pc).varint(3, 1).string(4, name).varint(5, 16).string(6, file).string(8, "abcdef12")

  private fun bytes(tid: Long = 43): ByteArray = ProtoWriter(512)
    .varint(1, 1).string(2, "fingerprint").varint(5, 42).varint(6, tid)
    .message(10, ProtoWriter(64).varint(1, 11).string(2, "SIGSEGV").varint(3, 1).string(4, "SEGV_MAPERR").varint(8, 1).varint(9, 0x10))
    .string(14, "boom")
    .message(16, ProtoWriter(16).varint(1, 42).message(2, ProtoWriter(8).varint(1, 42)))
    .message(16, ProtoWriter(256).varint(1, 43).message(2, ProtoWriter(256).varint(1, 43)
      .message(4, frame(0x1234, 0x7000001234, "crash_here", "/data/app/lib/arm64/libshop.so"))
      .message(4, frame(0x50, 0x7100000050, "", "/system/lib64/libc.so"))))
    .message(17, ProtoWriter(64).varint(1, 0x7000000000).varint(2, 0x7000010000).string(7, "/data/app/lib/arm64/libshop.so"))
    .toByteArray()

  @Test
  fun aTombstoneBecomesANativeCrash() {
    val r = CrashReport.parse(Tombstone.read(bytes().inputStream())!!.report(previous, exit))!!
    val a = r.attributes()
    assertEquals("SIGSEGV", a["exception.type"])
    assertEquals("Fatal signal 11 (SIGSEGV) SEGV_MAPERR at 0x0000000000000010: boom", a["exception.message"])
    assertEquals("native", a["ouo.exception.kind"])
    assertEquals("signal", a["ouo.crash.mechanism"])
    assertEquals("arm64", a["ouo.crash.arch"])
    assertEquals(false, a["ouo.crash.thread_main"])
    assertEquals("c".repeat(32), a["session.id"])
    val stack = a["exception.stacktrace"] as String
    assertTrue(stack, stack.contains("0   libshop.so                      0x0000007000001234 0x0000007000000000 + 4660 (crash_here+16)"))
    assertTrue(stack, stack.contains("0x0000007000000000 - 0x700000ffff libshop.so arm64 <abcdef12> /data/app/lib/arm64/libshop.so"))
  }

  @Test
  fun garbageIsNoTombstone() {
    val good = bytes()
    val random = java.util.Random(1)
    // Cut anywhere, or with bytes changed: null or a report, never an exception, and quickly.
    for (n in 0 until good.size) Tombstone.read(good.copyOf(n).inputStream())?.report(previous, exit)
    repeat(5_000) {
      val bad = good.clone()
      repeat(3) { bad[random.nextInt(bad.size)] = random.nextInt().toByte() }
      Tombstone.read(bad.inputStream())?.report(previous, exit)
    }
    assertNull(Tombstone.read(ByteArray(0).inputStream()))
    assertNull(Tombstone.read("--- plain text".toByteArray().inputStream()))
    assertNull(Tombstone.read(object : InputStream() {
      override fun read(): Int = throw java.io.IOException()
    }))
    assertNull(Tombstone.read(bytes(tid = 99).inputStream()))
  }
}
