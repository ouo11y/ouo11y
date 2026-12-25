package dev.ouo.signals.core

import java.io.InputStream
import org.json.JSONArray
import org.json.JSONObject

/**
 * A native crash as Android 12+ keeps it (checklist N104): `ApplicationExitInfo.getTraceInputStream`
 * of a `REASON_CRASH_NATIVE` exit is the protobuf tombstone debuggerd wrote (AOSP
 * `system/core/debuggerd/proto/tombstone.proto`). Read here field by field, so native crashes need
 * no signal handler in the app's process and no NDK code in the SDK.
 */
class Tombstone private constructor(
  private val arch: String,
  private val signal: JSONObject,
  private val abortMessage: String,
  private val mainThread: Boolean,
  private val frames: List<Frame>,
  private val mappings: List<Mapping>,
) {
  private class Frame(val relPc: Long, val pc: Long, val function: String, val file: String, val buildId: String)

  private class Mapping(val begin: Long, val end: Long, val name: String)

  /** The report in the format of `sdk/react-native/src/crash.ts`: `instruction_addr` minus `image_addr` is the address to symbolicate. */
  fun report(previous: RunState, exit: Exit): String {
    val images = LinkedHashMap<String, JSONObject>()
    val out = JSONArray()
    for (f in frames) {
      val base = hex(f.pc - f.relPc)
      out.put(JSONObject().put("instruction_addr", hex(f.pc)).put("image_addr", base).apply { if (f.function.isNotEmpty()) put("function", f.function) })
      images.getOrPut(base) {
        val end = mappings.filter { it.name == f.file && it.begin >= f.pc - f.relPc }.maxOfOrNull { it.end } ?: f.pc
        JSONObject().put("code_file", f.file).put("debug_id", f.buildId).put("image_addr", base).put("image_size", end - (f.pc - f.relPc)).put("image_vmaddr", "0x0")
      }
    }
    val o = JSONObject()
      .put("version", 1).put("platform", "android").put("mechanism", "signal")
      .put("timestamp_ms", exit.timestampMs).put("session_id", previous.sessionId)
      .put("arch", arch).put("thread", JSONObject().put("main", mainThread)).put("signal", signal)
      .put("frames", out).put("images", JSONArray(images.values))
    if (previous.sessionStartedMs > 0) o.put("session_started_ms", previous.sessionStartedMs)
    if (abortMessage.isNotEmpty()) o.put("abort_message", abortMessage)
    return o.toString()
  }

  companion object {
    /** A tombstone also holds memory dumps and the log; more than this is not read. */
    private const val MAX_BYTES = 8 * 1024 * 1024
    private val ARCH = listOf("arm", "arm64", "x86", "x86_64", "riscv64")

    private fun hex(v: Long) = "0x" + java.lang.Long.toHexString(v).padStart(16, '0')

    /** Null when it is not a readable tombstone. Never throws. */
    fun read(input: InputStream): Tombstone? = try {
      val out = java.io.ByteArrayOutputStream()
      val buffer = ByteArray(16 * 1024)
      while (out.size() < MAX_BYTES) {
        val n = input.read(buffer)
        if (n < 0) break
        out.write(buffer, 0, n)
      }
      parse(out.toByteArray())
    } catch (e: Exception) {
      null
    }

    private fun parse(bytes: ByteArray): Tombstone? {
      var arch = 0
      var pid = 0L
      var tid = 0L
      var signal = JSONObject()
      var abort = ""
      val threads = HashMap<Long, ByteArray>()
      val mappings = ArrayList<Mapping>()
      Fields(bytes).forEach { n, v, b ->
        when (n) {
          1 -> arch = v.toInt()
          5 -> pid = v
          6 -> tid = v
          10 -> if (b != null) signal = signal(b)
          14 -> if (b != null) abort = String(b, Charsets.UTF_8).take(1024)
          16 -> if (b != null) {
            var id = 0L
            var thread: ByteArray? = null
            Fields(b).forEach { k, kv, kb -> if (k == 1) id = kv else if (k == 2) thread = kb }
            thread?.let { threads[id] = it }
          }
          17 -> if (b != null) mapping(b)?.let(mappings::add)
        }
      }
      val crashed = threads[tid] ?: return null
      val frames = ArrayList<Frame>()
      Fields(crashed).forEach { n, _, b -> if (n == 4 && b != null && frames.size < Report.MAX_FRAMES) frames.add(frame(b)) }
      return Tombstone(ARCH.getOrElse(arch) { "unknown" }, signal, abort, tid == pid, frames, mappings)
    }

    private fun signal(b: ByteArray): JSONObject {
      val o = JSONObject()
      var hasAddress = false
      var address = 0L
      Fields(b).forEach { n, v, s ->
        when (n) {
          1 -> o.put("number", v.toInt())
          2 -> o.put("name", text(s))
          3 -> o.put("code", v.toInt())
          4 -> o.put("code_name", text(s))
          8 -> hasAddress = v != 0L
          9 -> address = v
        }
      }
      if (hasAddress) o.put("address", hex(address))
      return o
    }

    private fun frame(b: ByteArray): Frame {
      var relPc = 0L
      var pc = 0L
      var function = ""
      var offset = 0L
      var file = ""
      var buildId = ""
      Fields(b).forEach { n, v, s ->
        when (n) {
          1 -> relPc = v
          2 -> pc = v
          4 -> function = text(s)
          5 -> offset = v
          6 -> file = text(s)
          8 -> buildId = text(s)
        }
      }
      return Frame(relPc, pc, if (function.isEmpty()) "" else "$function+$offset", file, buildId)
    }

    private fun mapping(b: ByteArray): Mapping? {
      var begin = 0L
      var end = 0L
      var name = ""
      Fields(b).forEach { n, v, s -> if (n == 1) begin = v else if (n == 2) end = v else if (n == 7) name = text(s) }
      return if (name.isEmpty()) null else Mapping(begin, end, name)
    }

    private fun text(b: ByteArray?): String = b?.let { String(it, Charsets.UTF_8).take(1024) } ?: ""
  }

  /** The fields of one protobuf message: number, varint or fixed value, bytes when length-delimited. */
  private class Fields(private val b: ByteArray) {
    private var i = 0

    private fun varint(): Long {
      var shift = 0
      var out = 0L
      while (true) {
        val x = b[i++].toInt()
        out = out or ((x and 0x7f).toLong() shl shift)
        if (x and 0x80 == 0) return out
        shift += 7
        require(shift < 64)
      }
    }

    private fun fixed(n: Int): Long {
      var out = 0L
      for (k in 0 until n) out = out or ((b[i + k].toLong() and 0xff) shl (8 * k))
      i += n
      return out
    }

    inline fun forEach(field: (Int, Long, ByteArray?) -> Unit) {
      while (i < b.size) {
        val tag = varint()
        val n = (tag ushr 3).toInt()
        when ((tag and 7).toInt()) {
          0 -> field(n, varint(), null)
          1 -> field(n, fixed(8), null)
          2 -> {
            val len = varint()
            require(len >= 0 && i + len <= b.size)
            val from = i
            i += len.toInt()
            field(n, 0, b.copyOfRange(from, i))
          }
          5 -> field(n, fixed(4), null)
          else -> throw IllegalArgumentException("wire type")
        }
      }
    }
  }
}
