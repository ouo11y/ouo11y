package dev.ouo.sdk.core

/** Decodes just enough OTLP to read back what was sent. */
class Received(val name: String, val attributes: Map<String, Any?>, val body: String, val timeMs: Long, val traceId: String, val severity: Long, val status: Long = 0)

object Decode {
  class Field(val n: Int, val v: Long, val b: ByteArray)

  fun fields(b: ByteArray): List<Field> {
    val out = ArrayList<Field>()
    var i = 0
    fun varint(): Long {
      var r = 0L
      var s = 0
      while (true) {
        val x = b[i++].toInt()
        r = r or ((x and 0x7f).toLong() shl s)
        if (x and 0x80 == 0) return r
        s += 7
      }
    }
    fun fixed(k: Int): Long = (0 until k).fold(0L) { a, j -> a or ((b[i + j].toLong() and 0xff) shl (8 * j)) }.also { i += k }
    while (i < b.size) {
      val tag = varint()
      val n = (tag ushr 3).toInt()
      when ((tag and 7).toInt()) {
        0 -> out.add(Field(n, varint(), ByteArray(0)))
        1 -> out.add(Field(n, fixed(8), ByteArray(0)))
        5 -> out.add(Field(n, fixed(4), ByteArray(0)))
        2 -> {
          val len = varint().toInt()
          out.add(Field(n, 0, b.copyOfRange(i, i + len)))
          i += len
        }
        else -> error("wire type")
      }
    }
    return out
  }

  private fun List<Field>.sub(n: Int) = filter { it.n == n }.map { fields(it.b) }

  private fun List<Field>.str(n: Int) = firstOrNull { it.n == n }?.b?.let { String(it) } ?: ""

  private fun value(f: List<Field>): Any? = f.firstOrNull()?.let {
    when (it.n) {
      1 -> String(it.b)
      2 -> it.v != 0L
      3 -> it.v
      4 -> Double.fromBits(it.v)
      5 -> fields(it.b).map { e -> value(fields(e.b)) }
      else -> null
    }
  }

  private fun List<Field>.attributes(n: Int) = sub(n).associate { it.str(1) to value(it.sub(2).first()) }

  private fun List<Field>.hex(n: Int) = firstOrNull { it.n == n }?.b?.joinToString("") { "%02x".format(it) } ?: ""

  fun resource(request: ByteArray) = fields(request).sub(1).first().sub(1).first().attributes(1)

  fun records(request: ByteArray, traces: Boolean): List<Received> = fields(request).sub(1).flatMap { it.sub(2) }.flatMap { it.sub(2) }.map { r ->
    if (traces) Received(r.str(5), r.attributes(9), "", r.first { it.n == 7 }.v / 1_000_000, r.hex(1), 0, r.sub(15).firstOrNull()?.firstOrNull { it.n == 3 }?.v ?: 0)
    else Received(r.str(12), r.attributes(6), r.sub(5).firstOrNull()?.let { value(it) as String } ?: "", r.first { it.n == 1 }.v / 1_000_000, r.hex(9), r.first { it.n == 2 }.v)
  }
}
