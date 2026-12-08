package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream

class GzipTest {
  private fun gz(s: ByteArray) = ByteArrayOutputStream().also { GZIPOutputStream(it).use { g -> g.write(s) } }.toByteArray()

  @Test fun unpacksUtf8() { assertEquals("{\"a\":\"é\"}", Gzip.text(gz("{\"a\":\"é\"}".toByteArray()), 1000)) }
  @Test fun capStopsABomb() { assertThrows(Exception::class.java) { Gzip.text(gz(ByteArray(10_000)), 1000) } }
  @Test fun garbageFails() { assertThrows(Exception::class.java) { Gzip.text("nope".toByteArray(), 1000) } }
}
