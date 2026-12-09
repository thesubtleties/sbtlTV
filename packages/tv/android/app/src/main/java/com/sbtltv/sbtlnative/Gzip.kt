package com.sbtltv.sbtlnative

import java.io.ByteArrayOutputStream
import java.util.zip.GZIPInputStream

// A received setup is gzipped JSON; capped so a small drop can't unpack to gigabytes.
object Gzip {
  fun text(gz: ByteArray, maxBytes: Int): String {
    val out = ByteArrayOutputStream()
    val buf = ByteArray(16384)
    GZIPInputStream(gz.inputStream()).use { g ->
      while (true) {
        val n = g.read(buf)
        if (n < 0) break
        if (out.size() + n > maxBytes) throw IllegalStateException("too big")
        out.write(buf, 0, n)
      }
    }
    return out.toString(Charsets.UTF_8.name())
  }
}
