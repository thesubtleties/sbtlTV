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
  // A body that trickles (64 KiB every 200 ms) so the download is mid-flight when we cancel.
  private fun slowBody() = MockResponse().setBody("x".repeat(4 * 1024 * 1024)).throttleBody(64 * 1024, 200, TimeUnit.MILLISECONDS)

  @Test fun `cancel mid-download closes the connection and deletes the partial file`() {
    MockWebServer().use { s ->
      s.enqueue(slowBody())
      val life = Lifetime(); val dest = tmp("part"); var err: Throwable? = null; val done = CountDownLatch(1)
      Thread { try { Transfers.fetchToFile(s.url("/big").toString(), dest.path, Long.MAX_VALUE, false, life) } catch (e: Throwable) { err = e } finally { done.countDown() } }.start()
      val t0 = System.currentTimeMillis()
      while (!dest.exists() || dest.length() == 0L) { assertTrue("bytes landed", System.currentTimeMillis() - t0 < 5000); Thread.sleep(20) }
      life.cancel()
      assertTrue("download stopped", done.await(3, TimeUnit.SECONDS))
      assertNotNull(err); assertFalse("partial file removed", dest.exists())
    }
  }
  @Test fun `another runtime's download is untouched`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("hello"))
      val dying = Lifetime(); dying.cancel()
      val r = Transfers.fetchToFile(s.url("/a").toString(), tmp("ok").path, 1000, false, Lifetime())
      assertEquals(200, r.status)
    }
  }
  @Test fun `a cancelled lifetime refuses new calls before any request`() {
    MockWebServer().use { s ->
      val life = Lifetime(); life.cancel()
      assertThrows(CancelledException::class.java) { Transfers.fetchText(s.url("/a").toString(), 1000, life) }
      assertEquals(0, s.requestCount)
    }
  }
  @Test fun `cancel stops a gunzip and deletes its output`() {
    val src = tmp("gz"); GZIPOutputStream(src.outputStream()).use { o -> repeat(64) { o.write(ByteArray(1024 * 1024)) } }
    val life = Lifetime(); val out = tmp("out"); life.cancel()
    assertThrows(CancelledException::class.java) { Transfers.gunzipFile(src.path, out.path, Long.MAX_VALUE, life) }
    assertFalse(out.exists())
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
