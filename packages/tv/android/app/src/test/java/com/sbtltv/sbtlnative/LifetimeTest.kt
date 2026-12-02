package com.sbtltv.sbtlnative

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream

class LifetimeTest {
  private fun tmp(name: String) = File.createTempFile("sbtl-life", name).also { it.delete() }
  // One 64 KiB chunk, then a 4 s stall: only closing the connection can end the download within the test's budget
  // (the per-chunk check never runs while the read is blocked).
  private fun stalledBody() = MockResponse().setBody("x".repeat(256 * 1024)).throttleBody(64 * 1024, 4, TimeUnit.SECONDS)
  private fun runAsync(work: () -> Unit): Pair<CountDownLatch, () -> Throwable?> {
    val done = CountDownLatch(1); var err: Throwable? = null
    Thread { try { work() } catch (e: Throwable) { err = e } finally { done.countDown() } }.start()
    return done to { err }
  }
  private fun waitForBytes(f: File) {
    val t0 = System.currentTimeMillis()
    while (!f.exists() || f.length() == 0L) { assertTrue("bytes landed", System.currentTimeMillis() - t0 < 5000); Thread.sleep(20) }
  }

  @Test fun `cancel mid-download closes the connection and deletes the partial file`() {
    MockWebServer().use { s ->
      s.enqueue(stalledBody())
      val life = Lifetime(); val dest = tmp("part")
      val (done, err) = runAsync { Transfers.fetchToFile(s.url("/big").toString(), dest.path, Long.MAX_VALUE, false, life) }
      waitForBytes(dest)
      life.cancel()
      assertTrue("download stopped by closing the connection", done.await(3, TimeUnit.SECONDS))
      assertNotNull(err()); assertFalse("partial file removed", dest.exists())
    }
  }
  @Test fun `cancelling one runtime mid-download leaves another runtime's download running to the end`() {
    MockWebServer().use { s ->
      s.enqueue(stalledBody())   // the dying runtime's download
      s.enqueue(MockResponse().setBody("y".repeat(512 * 1024)).throttleBody(64 * 1024, 100, TimeUnit.MILLISECONDS))
      val dying = Lifetime(); val other = Lifetime()
      val a = tmp("a"); val b = tmp("b")
      val (doneA, _) = runAsync { Transfers.fetchToFile(s.url("/a").toString(), a.path, Long.MAX_VALUE, false, dying) }
      waitForBytes(a)
      val (doneB, errB) = runAsync { Transfers.fetchToFile(s.url("/b").toString(), b.path, Long.MAX_VALUE, false, other) }
      waitForBytes(b)
      dying.cancel()
      assertTrue(doneA.await(3, TimeUnit.SECONDS))
      assertTrue("other download finished", doneB.await(10, TimeUnit.SECONDS))
      assertNull(errB()); assertEquals(512L * 1024, b.length())
    }
  }
  @Test fun `a cancelled lifetime refuses new calls before any request`() {
    MockWebServer().use { s ->
      val life = Lifetime(); life.cancel()
      assertThrows(CancelledException::class.java) { Transfers.fetchText(s.url("/a").toString(), 1000, life) }
      assertEquals(0, s.requestCount)
    }
  }
  @Test fun `cancel stops a running gunzip and deletes its output`() {
    // Random bytes barely compress: ~64 MB to inflate, long enough to cancel mid-loop.
    val src = tmp("gz"); val rnd = java.util.Random(7); val buf = ByteArray(1024 * 1024)
    GZIPOutputStream(src.outputStream()).use { o -> repeat(64) { rnd.nextBytes(buf); o.write(buf) } }
    val life = Lifetime(); val out = tmp("out")
    val (done, err) = runAsync { Transfers.gunzipFile(src.path, out.path, Long.MAX_VALUE, life) }
    waitForBytes(out)
    life.cancel()
    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertTrue("cancelled, not finished", err() is CancelledException); assertFalse(out.exists())
  }
  @Test fun `the shared no-runtime lifetime can't be cancelled`() {
    Lifetime.NONE.cancel()
    assertFalse(Lifetime.NONE.cancelled); Lifetime.NONE.check()
  }
  @Test fun `cancel closes the runtime's open readers only`() {
    val f = tmp("txt").apply { writeText("abc") }
    val mine = Lifetime(); val theirs = Lifetime()
    val a = TextReaders.open(f.path, 1, mine); val b = TextReaders.open(f.path, 1, theirs)
    mine.cancel()
    assertThrows(IllegalStateException::class.java) { TextReaders.read(a) }
    assertEquals("a", TextReaders.read(b)); TextReaders.close(b, theirs)
  }
}
