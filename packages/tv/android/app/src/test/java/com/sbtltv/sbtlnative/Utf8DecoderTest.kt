package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Test

class Utf8DecoderTest {
  private data class Case(val bytes: ByteArray, val expected: String)
  private val cases: List<Case> by lazy {
    javaClass.getResource("/utf8-fixture.tsv")!!.readText().lines().filter { it.isNotEmpty() }.map { line ->
      val (hex, units) = line.split('\t')
      val bytes = ByteArray(hex.length / 2) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
      val text = if (units.isEmpty()) "" else String(units.split(',').map { it.toInt(16).toChar() }.toCharArray())
      Case(bytes, text)
    }
  }
  private fun streamed(b: ByteArray, cuts: List<Int>): String {
    val d = Utf8Decoder(); val sb = StringBuilder(); var from = 0
    for (c in cuts + b.size) { sb.append(d.decode(b.copyOfRange(from, c))); from = c }
    return sb.append(d.end()).toString()
  }

  @Test fun `whole input matches TextDecoder on every fixture line`() {
    for (c in cases) assertEquals(c.bytes.joinToString(" ") { "%02x".format(it) }, c.expected, streamed(c.bytes, emptyList()))
  }
  @Test fun `split at every position matches TextDecoder`() {
    for (c in cases) for (p in 0..c.bytes.size) assertEquals("split $p", c.expected, streamed(c.bytes, listOf(p)))
  }
  @Test fun `one byte at a time matches TextDecoder`() {
    for (c in cases) assertEquals(c.expected, streamed(c.bytes, (1 until c.bytes.size).toList()))
  }
  @Test fun `a surrogate pair is never split across chunks`() {
    val b = "a😀b".toByteArray()
    val d = Utf8Decoder(); val parts = (0 until b.size).map { d.decode(b.copyOfRange(it, it + 1)) } + d.end()
    assertEquals(listOf("a", "", "", "", "😀", "b", ""), parts)
  }
  @Test fun `len reads only the filled part of a reused buffer`() {
    val buf = "héllo".toByteArray() + ByteArray(10) { 0x41 }
    assertEquals("héllo", Utf8Decoder().decode(buf, 6))
  }
  // Review additions (PR #224 lens 4): the fixture's generator repeats 159 distinct lines and never puts a second byte
  // above ED's, above F4's or below F0's range, so these bounds are pinned here (expected: Node's TextDecoder).
  @Test fun `lead-byte second-byte bounds match TextDecoder (surrogates, above U+10FFFF, overlongs)`() {
    val f = '\uFFFD'.toString()
    val want = mapOf(
      "eda080" to f.repeat(3), "edbfbf" to f.repeat(3), "ed9fbf" to "\uD7FF",
      "f4908080" to f.repeat(4), "f4bfbfbf" to f.repeat(4), "f48fbfbf" to String(Character.toChars(0x10FFFF)),
      "f08fbfbf" to f.repeat(4), "f0808080" to f.repeat(4), "f0908080" to String(Character.toChars(0x10000)),
      "e09fbf" to f.repeat(3), "e0a080" to "\u0800", "f5808080" to f.repeat(4), "c080" to f.repeat(2),
      "eda0" to f.repeat(2), "f490" to f.repeat(2), "f08f" to f.repeat(2),
    )
    for ((hex, text) in want) {
      val b = ByteArray(hex.length / 2) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
      for (p in 0..b.size) assertEquals("$hex split $p", text, streamed(b, listOf(p)))
    }
  }
}
