package com.sbtltv.sbtlnative

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream

class SizeCapException : IOException("size cap exceeded")
data class TextResult(val status: Int, val statusText: String, val location: String?, val text: String)
data class FetchResult(val status: Int, val location: String?, val bytes: Long, val statusText: String = "")

object Transfers {
  // One hop only: the redirect loop and the LAN guard live in TypeScript (net.ts), so they are the shared code's.
  private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .connectTimeout(30, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).build()
  // Provider API requests wait as long as desktop's fetch does for a slow panel's first byte (undici: 300 s).
  private val providerClient = client.newBuilder().readTimeout(300, TimeUnit.SECONDS).build()
  internal fun clientFor(decoded: Boolean): OkHttpClient = if (decoded) providerClient else client

  // decoded = false: a download (EPG, TMDB) byte for byte: identity encoding, no-cache.
  // decoded = true: the request a provider client makes with fetch (no-cache, as cache: 'no-store'): OkHttp asks for gzip
  // and decodes it itself; the cap counts decoded bytes. Any non-2xx writes nothing and leaves `dest` as it was.
  fun fetchToFile(url: String, dest: String, maxBytes: Long, decoded: Boolean = false, life: Lifetime = Lifetime.NONE): FetchResult {
    life.check()
    val b = Request.Builder().url(url)
    if (!decoded) b.header("Accept-Encoding", "identity").header("Cache-Control", "no-cache")
    // What desktop's fetch sends for cache: 'no-store'; Accept-Encoding stays OkHttp's own (gzip, decoded by it).
    else b.header("Cache-Control", "no-cache").header("Pragma", "no-cache")
    val call = clientFor(decoded).newCall(b.build())
    return life.track(call) { call.execute().use { res ->
      val code = res.code
      if (code in 300..399) return@track FetchResult(code, res.header("Location"), 0, res.message)
      if (code !in 200..299) return@track FetchResult(code, null, 0, res.message)
      val out = File(dest)
      try {
        var total = 0L
        res.body!!.byteStream().use { input -> out.outputStream().use { o ->
          val buf = ByteArray(64 * 1024)
          while (true) { life.check(); val n = input.read(buf); if (n < 0) break; total += n; if (total > maxBytes) throw SizeCapException(); o.write(buf, 0, n) }
        } }
        FetchResult(code, null, total, res.message)
      } catch (e: Exception) { out.delete(); throw e }
    } }
  }

  fun sha256File(path: String, life: Lifetime = Lifetime.NONE): String {
    life.check()
    val md = java.security.MessageDigest.getInstance("SHA-256")
    File(path).inputStream().use { input ->
      val buf = ByteArray(256 * 1024)
      while (true) { life.check(); val n = input.read(buf); if (n < 0) break; md.update(buf, 0, n) }
    }
    return md.digest().joinToString("") { "%02x".format(it) }
  }

  // rename(2): replaces the target atomically on the same filesystem (callers keep both in one folder).
  fun renameFile(from: String, to: String) {
    val src = File(from)
    if (!src.exists()) throw java.io.FileNotFoundException(from)
    if (!src.renameTo(File(to))) throw IOException("rename failed")
  }

  fun gunzipFile(src: String, dest: String, maxBytes: Long, life: Lifetime = Lifetime.NONE) {
    life.check()
    val out = File(dest)
    try {
      var total = 0L
      GZIPInputStream(File(src).inputStream().buffered(), 64 * 1024).use { input -> out.outputStream().use { o ->
        val buf = ByteArray(64 * 1024)
        while (true) { life.check(); val n = input.read(buf); if (n < 0) break; total += n; if (total > maxBytes) throw SizeCapException(); o.write(buf, 0, n) }
      } }
    } catch (e: Exception) { out.delete(); throw e }
  }

  // One hop of a provider API request with the body as text (the worker's fetch in PR C): the same request as
  // fetchToFile(decoded = true); the body decoded like TextDecoder; only a 2xx body is read.
  fun fetchText(url: String, maxBytes: Long, life: Lifetime = Lifetime.NONE): TextResult {
    life.check()
    val req = Request.Builder().url(url).header("Cache-Control", "no-cache").header("Pragma", "no-cache").build()
    val call = clientFor(decoded = true).newCall(req)
    return life.track(call) { call.execute().use { res ->
      val code = res.code
      if (code in 300..399) return@track TextResult(code, res.message, res.header("Location"), "")
      if (code !in 200..299) return@track TextResult(code, res.message, null, "")
      // Decoded as it arrives (no whole-body byte copy). Java chars are 2 bytes and the builder grows by doubling,
      // then toString() copies once, so the peak is a few times the body: maxBytes must stay well inside the heap
      // (the worker fetch passes 32 MB). Presized from Content-Length (absent when OkHttp un-gzips), never past
      // 8 MB: a panel's header alone must not reserve memory. A leading BOM goes, as fetch's text() does.
      val len = res.body!!.contentLength()
      val sb = StringBuilder(if (len > 0) minOf(len, maxBytes, 8L * 1024 * 1024).toInt() else 16 * 1024)
      val dec = Utf8Decoder(); var started = false; var total = 0L
      fun add(piece: String) {
        if (piece.isEmpty()) return
        if (!started) { started = true; sb.append(piece, if (piece[0] == '\uFEFF') 1 else 0, piece.length) } else sb.append(piece)
      }
      res.body!!.byteStream().use { input ->
        val buf = ByteArray(64 * 1024)
        while (true) {
          life.check()
          val n = input.read(buf); if (n < 0) break
          total += n; if (total > maxBytes) throw SizeCapException()
          add(dec.decode(buf, n))
        }
      }
      add(dec.end())
      TextResult(code, res.message, null, sb.toString())
    } }
  }
}
