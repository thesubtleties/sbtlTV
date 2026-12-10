package com.sbtltv.sbtlnative

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files as NioFiles

class FileOpsTest {
  private fun dir() = NioFiles.createTempDirectory("sbtl-files").toFile()

  @Test fun `exists, list, size`() {
    val d = dir(); File(d, "b.txt").writeText("abc"); File(d, "a.txt").writeText("")
    assertEquals(listOf("a.txt", "b.txt"), FileOps.list(d.path))
    assertEquals(3L, FileOps.size(File(d, "b.txt").path))
    assertEquals(listOf(true, false), listOf(FileOps.exists(File(d, "a.txt").path), FileOps.exists(File(d, "nope").path)))
    assertEquals(emptyList<String>(), FileOps.list(File(d, "nope").path))
  }
  @Test fun `remove ignores a missing file, removeStrict rejects it`() {
    val d = dir(); val f = File(d, "x").apply { writeText("1") }
    FileOps.remove(f.path); assertFalse(f.exists()); FileOps.remove(f.path)
    assertThrows(FileNotFoundException::class.java) { FileOps.removeStrict(f.path) }
    val g = File(d, "y").apply { writeText("1") }; FileOps.removeStrict(g.path); assertFalse(g.exists())
  }
  @Test fun `mkdirs makes nested folders and is fine when they exist`() {
    val p = File(dir(), "a/b/c").path; FileOps.mkdirs(p); FileOps.mkdirs(p); assertTrue(File(p).isDirectory)
  }
  @Test fun `writeText writes UTF-8 and replaces the file`() {
    val f = File(dir(), "t.json"); FileOps.writeText(f.path, "longer first"); FileOps.writeText(f.path, "é€😀")
    assertArrayEquals("é€😀".toByteArray(), f.readBytes())
  }
  @Test fun `readHead returns at most the first n bytes, a missing file throws`() {
    val f = File(dir(), "h").apply { writeBytes(byteArrayOf(1, 2, 3)) }
    assertArrayEquals(byteArrayOf(1, 2), FileOps.readHead(f.path, 2))
    assertArrayEquals(byteArrayOf(1, 2, 3), FileOps.readHead(f.path, 10))
    assertThrows(FileNotFoundException::class.java) { FileOps.readHead(File(f.parent, "nope").path, 4) }
  }
  // Review additions (PR #224 lens 4): the two-file case above can come back sorted by luck.
  @Test fun `list is sorted whatever order the files were made in`() {
    val d = dir(); val names = (0 until 40).map { "f%02d".format((it * 17) % 40) }
    names.forEach { File(d, it).writeText("") }
    assertEquals(names.sorted(), FileOps.list(d.path))
  }

  @Test fun atomicWriteReplacesTheFileAndLeavesNoTemp() {
    val d = dir(); val p = File(d, "s.json").path
    FileOps.writeAtomic(p, "one é")
    FileOps.writeAtomic(p, "two")
    assertEquals("two", File(p).readText())
    assertEquals(listOf("s.json"), d.list()!!.toList())
  }

  // Two runtimes (an old Sync worker finishing, a new one starting) can write the same file at once: each write is
  // its own whole file, never a mix of two.
  @Test fun concurrentAtomicWritesNeverMix() {
    val d = dir(); val p = File(d, "s.json").path
    val threads = (0 until 6).map { t -> Thread { repeat(15) { FileOps.writeAtomic(p, ('a' + t).toString().repeat(200_000)) } } }
    threads.forEach { it.start() }; threads.forEach { it.join() }
    val got = File(p).readText()
    assertEquals(200_000, got.length)
    assertEquals(1, got.toSet().size)
    assertEquals(listOf("s.json"), d.list()!!.toList())
  }

  // Each write uses a temp name of its own: one left behind (or in use by another writer) never blocks or mixes in.
  @Test fun atomicWriteDoesNotDependOnAFixedTempName() {
    val d = dir(); val p = File(d, "s.json").path
    File("$p.tmp").mkdirs()
    FileOps.writeAtomic(p, "fresh")
    assertEquals("fresh", File(p).readText())
  }
}
