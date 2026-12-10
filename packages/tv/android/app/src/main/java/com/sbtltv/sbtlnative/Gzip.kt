package com.sbtltv.sbtlnative

import java.io.ByteArrayOutputStream
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

// A received setup and Sync's boxes are gzipped; unpacking is capped so a small input can't unpack to gigabytes.
object Gzip {
  fun gzip(b: ByteArray): ByteArray = ByteArrayOutputStream().also { o -> GZIPOutputStream(o).use { it.write(b) } }.toByteArray()

  fun gunzip(gz: ByteArray, maxBytes: Int): ByteArray {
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
    return out.toByteArray()
  }

  fun text(gz: ByteArray, maxBytes: Int): String = String(gunzip(gz, maxBytes), Charsets.UTF_8)
}
