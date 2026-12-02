package com.sbtltv.sbtlnative

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.FileNotFoundException

class TextReadersTest {
  private fun file(bytes: ByteArray) = File.createTempFile("sbtl-text", ".txt").also { it.writeBytes(bytes) }
  private fun readAll(id: Int): List<String> { val out = mutableListOf<String>(); while (true) { out += TextReaders.read(id) ?: break }; return out }

  @Test fun `chunks join to the decoded file at odd chunk sizes, characters whole`() {
    val text = "aé€😀\n".repeat(300) + "Café"
    for (size in listOf(1, 2, 3, 5, 7, 1021, 65536)) {
      val id = TextReaders.open(file(text.toByteArray()).path, size)
      val chunks = readAll(id); TextReaders.close(id)
      assertEquals("size $size", text, chunks.joinToString(""))
      assertFalse(chunks.any { it.isNotEmpty() && Character.isHighSurrogate(it.last()) })
      assertFalse(chunks.any { it.contains('�') })
    }
  }
  @Test fun `invalid bytes and a truncated tail decode like TextDecoder`() {
    val id = TextReaders.open(file(byteArrayOf(0x61, 0xff.toByte(), 0x62, 0xe2.toByte(), 0x82.toByte())).path, 2)
    assertEquals("a�b�", readAll(id).joinToString("")); TextReaders.close(id)
  }
  @Test fun `after the end read keeps returning null, close frees the id`() {
    val id = TextReaders.open(file("x".toByteArray()).path, 4)
    assertEquals(listOf("x"), readAll(id)); assertNull(TextReaders.read(id))
    TextReaders.close(id)
    assertThrows(IllegalStateException::class.java) { TextReaders.read(id) }
  }
  @Test fun `an empty file gives no chunks, a missing file throws`() {
    val id = TextReaders.open(file(ByteArray(0)).path, 8); assertEquals(emptyList<String>(), readAll(id)); TextReaders.close(id)
    assertThrows(FileNotFoundException::class.java) { TextReaders.open("/nonexistent/sbtl.txt", 8) }
  }
  // Review additions (PR #224 lens 4).
  @Test fun `close releases the file handle`() {
    val fds = File("/proc/self/fd"); org.junit.Assume.assumeTrue(fds.isDirectory)
    val f = file("abc".toByteArray()); val before = fds.list()!!.size
    val ids = (1..50).map { TextReaders.open(f.path, 8) }
    ids.forEach { TextReaders.close(it) }
    assertTrue("open handles after close: ${fds.list()!!.size} vs $before", fds.list()!!.size <= before + 2)
  }
}
