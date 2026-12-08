package com.sbtltv.sbtlnative

import java.io.File
import java.io.FileNotFoundException
import java.io.IOException

// The Files contract (packages/data/src/platform.ts) on java.io.File (API 24: no java.nio.file in app code).
object FileOps {
  fun exists(p: String) = File(p).exists()
  // Sorted, so results don't depend on the filesystem's order.
  fun list(dir: String): List<String> = File(dir).list()?.sorted() ?: emptyList()
  fun size(p: String): Long = File(p).length()
  // Never throws for a missing file.
  fun remove(p: String) { val f = File(p); if (f.exists() && !f.delete() && f.exists()) throw IOException("could not remove") }
  // Rejects when the delete fails, a missing file included.
  fun removeStrict(p: String) { val f = File(p); if (!f.exists()) throw FileNotFoundException(p); if (!f.delete()) throw IOException("could not remove") }
  fun mkdirs(p: String) { val d = File(p); if (!d.isDirectory && !d.mkdirs() && !d.isDirectory) throw IOException("could not create folder") }
  fun writeText(p: String, text: String) = File(p).writeText(text, Charsets.UTF_8)
  /** Written and flushed to the storage (fsync) before it returns: what a rename then puts in place survives a power cut. */
  fun writeTextDurable(p: String, text: String) {
    java.io.FileOutputStream(p).use { out -> out.write(text.toByteArray(Charsets.UTF_8)); out.fd.sync() }
  }
  fun readHead(p: String, bytes: Int): ByteArray {
    File(p).inputStream().use { s ->
      val b = ByteArray(bytes.coerceAtLeast(0)); var n = 0
      while (n < b.size) { val r = s.read(b, n, b.size - n); if (r < 0) break; n += r }
      return b.copyOf(n)
    }
  }
}
