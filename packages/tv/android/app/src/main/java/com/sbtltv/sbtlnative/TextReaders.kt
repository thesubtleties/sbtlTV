package com.sbtltv.sbtlnative

import java.io.File
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

// Chunked text reading for Files.readText: about chunkBytes bytes per read, decoded by Utf8Decoder, so every chunk is
// whole characters (a split one waits for the next read). Ids are process-wide; each runtime's readers close when
// that runtime goes away (its Lifetime).
object TextReaders {
  private class Reader(val input: InputStream, val buf: ByteArray) { val decoder = Utf8Decoder(); var done = false }
  private val readers = ConcurrentHashMap<Int, Reader>()
  private val nextId = AtomicInteger(1)

  fun open(path: String, chunkBytes: Int, life: Lifetime = Lifetime.NONE): Int {
    val input = File(path).inputStream()   // FileNotFoundException for a missing file
    val id = nextId.getAndIncrement()
    readers[id] = Reader(input, ByteArray(chunkBytes.coerceIn(1, 4 * 1024 * 1024)))
    life.ownReader(id)
    return id
  }

  // The next chunk; "" when a read ended inside a character (it comes whole next time); null once the file is done.
  fun read(id: Int): String? {
    val r = readers[id] ?: throw IllegalStateException("text reader $id is closed")
    synchronized(r) {
      if (r.done) return null
      val n = r.input.read(r.buf)
      if (n < 0) { r.done = true; val rest = r.decoder.end(); return rest.ifEmpty { null } }
      return r.decoder.decode(r.buf, n)
    }
  }

  // Under the reader's lock: a close (e.g. its runtime going away) never lands inside a read on another thread, where
  // a reused file descriptor could hand that read another file's bytes.
  fun close(id: Int, life: Lifetime = Lifetime.NONE) { life.releaseReader(id); readers.remove(id)?.let { r -> synchronized(r) { r.input.close() } } }
}
