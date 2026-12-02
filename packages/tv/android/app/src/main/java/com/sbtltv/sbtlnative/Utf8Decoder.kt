package com.sbtltv.sbtlnative

// Streaming UTF-8 decoder, the Kotlin twin of src/platform/utf8.ts: a character split across chunks is carried into
// the next call; invalid sequences become U+FFFD exactly as WHATWG TextDecoder (maximal subpart). A leading BOM is
// kept (TextDecoder with ignoreBOM: true; desktop's createReadStream keeps it too; json-items drops BOMs itself).
// Checked against Node's TextDecoder (test resources utf8-fixture.tsv, shared with utf8.test.ts). Keep the two in step.
class Utf8Decoder {
  private var carry = ByteArray(0)

  fun decode(input: ByteArray, len: Int = input.size): String {
    val bytes = if (carry.isEmpty()) input.copyOfRange(0, len) else carry + input.copyOfRange(0, len)
    var end = bytes.size
    // Hold back an incomplete sequence at the end (at most 3 bytes).
    var back = 1
    while (back <= 3 && back <= bytes.size) {
      val b = bytes[bytes.size - back].toInt() and 0xff
      if (b and 0xc0 == 0x80) { back++; continue }       // continuation byte: keep looking for the lead
      val need = if (b >= 0xf0) 4 else if (b >= 0xe0) 3 else if (b >= 0xc0) 2 else 1
      if (need > back) end = bytes.size - back            // lead byte whose sequence is not complete yet
      break
    }
    carry = bytes.copyOfRange(end, bytes.size)
    return decodeComplete(bytes, 0, end)
  }

  fun end(): String { val rest = carry; carry = ByteArray(0); return if (rest.isEmpty()) "" else decodeComplete(rest, 0, rest.size) }

  companion object {
    fun decodeComplete(b: ByteArray, from: Int, to: Int): String {
      val sb = StringBuilder(to - from)
      var i = from
      while (i < to) {
        val x = b[i].toInt() and 0xff
        if (x < 0x80) { sb.append(x.toChar()); i++; continue }
        val need = when (x) { in 0xc2..0xdf -> 1; in 0xe0..0xef -> 2; in 0xf0..0xf4 -> 3; else -> 0 }
        if (need == 0) { sb.append('�'); i++; continue }
        val lo = when (x) { 0xe0 -> 0xa0; 0xf0 -> 0x90; else -> 0x80 }
        val hi = when (x) { 0xed -> 0x9f; 0xf4 -> 0x8f; else -> 0xbf }
        var cp = when (need) { 1 -> x and 0x1f; 2 -> x and 0x0f; else -> x and 0x07 }
        var k = 0
        while (k < need && i + 1 + k < to) {
          val c = b[i + 1 + k].toInt() and 0xff
          if (if (k == 0) c < lo || c > hi else c and 0xc0 != 0x80) break
          cp = (cp shl 6) or (c and 0x3f); k++
        }
        if (k == need) sb.appendCodePoint(cp) else sb.append('�')
        i += 1 + k
      }
      return sb.toString()
    }
  }
}
