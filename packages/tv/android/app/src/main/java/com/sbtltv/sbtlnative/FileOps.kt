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
  /**
   * Replaces `p` so a power cut leaves the old file or the new one, never a cut-short one: written beside, flushed to
   * storage (fsync), renamed over, then the folder flushed so the rename itself is on storage too. Each write has a temp
   * name of its own, so two writers of one file (an ending Sync worker and a new one) never write into the same temp.
   */
  fun writeAtomic(p: String, text: String) {
    val tmp = File("$p.${java.util.UUID.randomUUID()}.tmp")
    try {
      java.io.FileOutputStream(tmp).use { out -> out.write(text.toByteArray(Charsets.UTF_8)); out.fd.sync() }
      if (!tmp.renameTo(File(p))) throw java.io.IOException("rename failed")
    } catch (e: Throwable) { tmp.delete(); throw e }
    syncFolder(File(p).absoluteFile.parent ?: return)
  }

  // Best effort: android.system.Os is the device's (JVM tests have only its stubs, which throw).
  private fun syncFolder(dir: String) {
    try {
      val fd = android.system.Os.open(dir, android.system.OsConstants.O_RDONLY, 0)
      try { android.system.Os.fsync(fd) } finally { android.system.Os.close(fd) }
    } catch (e: Throwable) { /* the file itself is synced; only the rename's own durability is lost */ }
  }
  fun readHead(p: String, bytes: Int): ByteArray {
    File(p).inputStream().use { s ->
      val b = ByteArray(bytes.coerceAtLeast(0)); var n = 0
      while (n < b.size) { val r = s.read(b, n, b.size - n); if (r < 0) break; n += r }
      return b.copyOf(n)
    }
  }
}
