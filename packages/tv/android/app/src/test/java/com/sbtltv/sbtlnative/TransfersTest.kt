package com.sbtltv.sbtlnative

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream

class TransfersTest {
  private fun tmp(name: String) = File.createTempFile("sbtl-test", name).also { it.delete() }

  @Test fun `a redirect returns its location and writes nothing`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "http://elsewhere/x"))
      val dest = tmp("r")
      val r = Transfers.fetchToFile(s.url("/a").toString(), dest.path, 1000)
      assertEquals(302, r.status); assertEquals("http://elsewhere/x", r.location); assertFalse(dest.exists())
    }
  }
  @Test fun `a 200 streams the body with identity encoding and no-cache`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("hello"))
      val dest = tmp("o")
      val r = Transfers.fetchToFile(s.url("/a").toString(), dest.path, 1000)
      assertEquals(200, r.status); assertEquals(5L, r.bytes); assertEquals("hello", dest.readText())
      val req = s.takeRequest(); assertEquals("identity", req.getHeader("Accept-Encoding")); assertEquals("no-cache", req.getHeader("Cache-Control"))
    }
  }
  @Test fun `cap deletes the file`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x".repeat(5000)))
      val dest = tmp("c")
      val e = assertThrows(SizeCapException::class.java) { Transfers.fetchToFile(s.url("/a").toString(), dest.path, 100) }
      assertNotNull(e); assertFalse(dest.exists())
    }
  }
  @Test fun `a 404 writes nothing`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(404))
      val dest = tmp("n")
      assertEquals(404, Transfers.fetchToFile(s.url("/a").toString(), dest.path, 100).status); assertFalse(dest.exists())
    }
  }
  @Test fun `gunzip inflates and its cap deletes`() {
    val src = tmp("g").also { f -> GZIPOutputStream(f.outputStream()).use { it.write("y".repeat(5000).toByteArray()) } }
    val ok = tmp("ok"); Transfers.gunzipFile(src.path, ok.path, 10_000); assertEquals(5000L, ok.length())
    val capped = tmp("cap")
    assertThrows(SizeCapException::class.java) { Transfers.gunzipFile(src.path, capped.path, 100) }; assertFalse(capped.exists())
    val notGz = tmp("ng").also { it.writeText("plain") }; val out = tmp("ngo")
    assertThrows(java.io.IOException::class.java) { Transfers.gunzipFile(notGz.path, out.path, 100) }; assertFalse(out.exists())
  }
  @Test fun `decoded mode asks for gzip and writes the decoded body`() {
    MockWebServer().use { s ->
      val raw = "[{\"name\":\"é\"}]".repeat(200)
      val gz = Buffer().also { b -> GZIPOutputStream(b.outputStream()).use { it.write(raw.toByteArray()) } }
      s.enqueue(MockResponse().addHeader("Content-Encoding", "gzip").setBody(gz))
      val dest = tmp("g")
      val r = Transfers.fetchToFile(s.url("/l").toString(), dest.path, 1_000_000, decoded = true)
      assertEquals(200, r.status); assertEquals(raw.toByteArray().size.toLong(), r.bytes); assertEquals(raw, dest.readText())
      val req = s.takeRequest(); assertEquals("gzip", req.getHeader("Accept-Encoding"))
      // As desktop fetch with cache: no-store: a cache must not answer the empty-answer retry.
      assertEquals("no-cache", req.getHeader("Cache-Control")); assertEquals("no-cache", req.getHeader("Pragma"))
    }
  }
  @Test fun `decoded mode caps on decoded bytes and deletes the file`() {
    MockWebServer().use { s ->
      val gz = Buffer().also { b -> GZIPOutputStream(b.outputStream()).use { it.write(ByteArray(10_000)) } }
      s.enqueue(MockResponse().addHeader("Content-Encoding", "gzip").setBody(gz))
      val dest = tmp("gc")
      assertThrows(SizeCapException::class.java) { Transfers.fetchToFile(s.url("/l").toString(), dest.path, 5_000, decoded = true) }
      assertFalse(dest.exists())
    }
  }
  @Test fun `a 500 returns status and text, writes nothing and leaves an earlier dest alone`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(500).setStatus("HTTP/1.1 500 Server Error"))
      val dest = tmp("e"); dest.writeText("earlier")
      val r = Transfers.fetchToFile(s.url("/l").toString(), dest.path, 1000, decoded = true)
      assertEquals(500, r.status); assertEquals("Server Error", r.statusText); assertEquals(0L, r.bytes); assertEquals("earlier", dest.readText())
    }
  }
  @Test fun `a 200 overwrites an earlier dest`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("new"))
      val dest = tmp("w"); dest.writeText("much longer earlier text")
      Transfers.fetchToFile(s.url("/l").toString(), dest.path, 1000, decoded = true)
      assertEquals("new", dest.readText())
    }
  }
  @Test fun `sha256File is lowercase hex of the whole file, read in chunks`() {
    val f = tmp("h"); val bytes = ByteArray(300_000) { (it % 251).toByte() }; f.writeBytes(bytes)
    val want = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    assertEquals(want, Transfers.sha256File(f.path))
    val empty = tmp("he"); empty.writeBytes(ByteArray(0))
    assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", Transfers.sha256File(empty.path))
  }
  @Test fun `sha256File of a missing file throws`() {
    assertThrows(java.io.IOException::class.java) { Transfers.sha256File(tmp("missing").path) }
  }
  @Test fun `rename replaces an existing target`() {
    val from = tmp("rf"); val to = tmp("rt"); from.writeText("new"); to.writeText("old")
    Transfers.renameFile(from.path, to.path)
    assertEquals("new", to.readText()); assertFalse(from.exists())
  }
  @Test fun `rename of a missing source throws and leaves the target`() {
    val to = tmp("rt2"); to.writeText("old")
    assertThrows(java.io.IOException::class.java) { Transfers.renameFile(tmp("nope").path, to.path) }
    assertEquals("old", to.readText())
  }
  // Review additions (lens 7).
  @Test fun `a body cut off mid-stream throws and leaves no partial file (both modes)`() {
    for (decoded in listOf(false, true)) MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x".repeat(300_000)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
      val dest = tmp("cut$decoded")
      assertThrows(java.io.IOException::class.java) { Transfers.fetchToFile(s.url("/l").toString(), dest.path, 1_000_000, decoded) }
      assertFalse(dest.exists())
    }
  }
  @Test fun `a body of exactly maxBytes is accepted (both modes)`() {
    for (decoded in listOf(false, true)) MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x".repeat(100)))
      val dest = tmp("eq$decoded")
      val r = Transfers.fetchToFile(s.url("/l").toString(), dest.path, 100, decoded)
      assertEquals(100L, r.bytes); assertEquals(100L, dest.length()); assertEquals("OK", r.statusText)
    }
  }
  @Test fun `rename that the system refuses throws and keeps the source`() {
    val from = tmp("rs"); from.writeText("new")
    val to = File(tmp("missing-dir"), "child")
    assertThrows(java.io.IOException::class.java) { Transfers.renameFile(from.path, to.path) }
    assertEquals("new", from.readText()); assertFalse(to.exists())
  }
  @Test fun `provider requests wait 300 s for an answer, downloads 120 s`() {
    assertEquals(300_000, Transfers.clientFor(decoded = true).readTimeoutMillis)
    assertEquals(120_000, Transfers.clientFor(decoded = false).readTimeoutMillis)
  }
  @Test fun `fetchText - the provider request, decoded body as text, status and location`() {
    MockWebServer().use { s ->
      val raw = "{\"user_info\":{\"auth\":1},\"é\":\"😀\"}"
      val gz = Buffer().also { b -> GZIPOutputStream(b.outputStream()).use { it.write(raw.toByteArray()) } }
      s.enqueue(MockResponse().addHeader("Content-Encoding", "gzip").setBody(gz))
      s.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/next"))
      s.enqueue(MockResponse().setResponseCode(404).setStatus("HTTP/1.1 404 Not Found").setBody("nope"))
      val ok = Transfers.fetchText(s.url("/a").toString(), 1000)
      assertEquals(200, ok.status); assertEquals(raw, ok.text)
      val req = s.takeRequest(); assertEquals("gzip", req.getHeader("Accept-Encoding")); assertEquals("no-cache", req.getHeader("Pragma"))
      val moved = Transfers.fetchText(s.url("/b").toString(), 1000)
      assertEquals(302, moved.status); assertEquals("/next", moved.location); assertEquals("", moved.text)
      val missing = Transfers.fetchText(s.url("/c").toString(), 1000)
      assertEquals(listOf("404", "Not Found", ""), listOf(missing.status.toString(), missing.statusText, missing.text))
    }
  }
  @Test fun `fetchText caps on decoded bytes`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x".repeat(5000)))
      assertThrows(SizeCapException::class.java) { Transfers.fetchText(s.url("/a").toString(), 100) }
    }
  }
  @Test fun `fetchText decodes invalid bytes like TextDecoder`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody(Buffer().write(byteArrayOf(0x61, 0xff.toByte(), 0x62))))
      assertEquals("a\uFFFDb", Transfers.fetchText(s.url("/a").toString(), 100).text)
    }
  }
  // Review additions (PR #224 lens 4).
  @Test fun `fetchText accepts a body of exactly maxBytes`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x".repeat(100)))
      assertEquals(100, Transfers.fetchText(s.url("/a").toString(), 100).text.length)
    }
  }
  @Test fun `fetchText drops a leading BOM like fetch's text() and keeps a later one`() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody(Buffer().write(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte())).writeUtf8("[\"a\uFEFFb\"]")))
      assertEquals("[\"a\uFEFFb\"]", Transfers.fetchText(s.url("/a").toString(), 1000).text)
    }
  }
  @Test fun `a BOM split across network reads is still dropped once`() {
    MockWebServer().use { s ->
      val body = Buffer().write(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte(), 0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte())).writeUtf8("é".repeat(100))
      s.enqueue(MockResponse().setBody(body).throttleBody(2, 1, TimeUnit.MILLISECONDS))   // 2-byte reads: both BOMs split
      val t = Transfers.fetchText(s.url("/a").toString(), 10_000).text
      assertEquals('\uFEFF', t[0]); assertEquals(101, t.length)   // only the first BOM goes; the second is content
    }
  }
  @Test fun `characters split across 64 KiB reads arrive whole`() {
    MockWebServer().use { s ->
      val text = "€".repeat(100_000)   // 3 bytes each: chunk edges fall inside characters
      s.enqueue(MockResponse().setBody(text))
      assertEquals(text, Transfers.fetchText(s.url("/a").toString(), 10_000_000).text)
    }
  }
  @Test fun `a huge Content-Length is not preallocated`() {
    // A panel declaring ~1.4 GB but sending 5 bytes: the old code reserved 1.4 G chars (OutOfMemoryError) before reading.
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("hello").setHeader("Content-Length", "1400000000").setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_END))
      assertThrows(java.io.IOException::class.java) { Transfers.fetchText(s.url("/a").toString(), 1_500_000_000L) }
    }
  }
}
