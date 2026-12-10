package com.sbtltv.sbtlnative

import org.junit.Assert.assertArrayEquals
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

  // Sync's boxes (protocol/sync.ts): bytes in and out, capped
  @Test fun bytesRoundTripAndCap() {
    val plain = ByteArray(100_000) { (it % 7).toByte() }
    val packed = Gzip.gzip(plain)
    assertArrayEquals(plain, Gzip.gunzip(packed, 100_000))
    assertThrows(IllegalStateException::class.java) { Gzip.gunzip(packed, 99_999) }
  }
  @Test fun readsNodeGzip() {
    // require('zlib').gzipSync(Buffer.from('sbtl')).toString('base64'), from Node
    val nodeGz = java.util.Base64.getDecoder().decode("H4sIAAAAAAAAAytOKskBAKFeyhwEAAAA")
    assertEquals("sbtl", String(Gzip.gunzip(nodeGz, 100), Charsets.UTF_8))
  }
  @Test fun emptyRoundTrips() { assertArrayEquals(ByteArray(0), Gzip.gunzip(Gzip.gzip(ByteArray(0)), 0)) }
}
