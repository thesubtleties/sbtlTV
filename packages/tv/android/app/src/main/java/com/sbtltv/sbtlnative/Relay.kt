package com.sbtltv.sbtlnative

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

// The sbtlTV relay from a worker runtime (TV Sync runs in its own worker, where React Native's fetch can't read bodies):
// one request as given (method, headers, body), no redirects, only to the relay's own origin, the reply capped. A whole
// call ends after CALL_TIMEOUT (a little past the relay client's own 60 s), so a relay that stops answering can't hold
// a shared network thread for minutes after the client gave up.
object Relay {
  class Reply(val status: Int, val headers: Map<String, String>, val text: String)
  private const val CALL_TIMEOUT_MS = 70_000L

  fun request(method: String, url: String, headers: Map<String, String>, body: String?, maxBytes: Long, origin: String, life: Lifetime = Lifetime.NONE, callTimeoutMs: Long = CALL_TIMEOUT_MS): Reply {
    val u = url.toHttpUrl(); val o = origin.toHttpUrl()
    require(u.scheme == o.scheme && u.host == o.host && u.port == o.port && u.username.isEmpty() && u.password.isEmpty()) { "not the relay" }
    life.check()
    val m = method.uppercase()
    // GET/HEAD/DELETE carry none; any other method needs one, empty when there is nothing to send (a cancel)
    val rb = if (m == "GET" || m == "HEAD" || m == "DELETE") null else (body ?: "").toRequestBody(headers.entries.firstOrNull { it.key.equals("content-type", true) }?.value?.toMediaTypeOrNull())
    val req = Request.Builder().url(u).apply { headers.forEach { (k, v) -> header(k, v) } }.method(m, rb).build()
    val call = Transfers.clientFor(decoded = false).newBuilder().callTimeout(callTimeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS).build().newCall(req)
    return life.track(call) { call.execute().use { res ->
      val bytes = java.io.ByteArrayOutputStream()
      res.body?.byteStream()?.use { input ->
        val buf = ByteArray(64 * 1024)
        while (true) { life.check(); val n = input.read(buf); if (n < 0) break; if (bytes.size() + n > maxBytes) throw SizeCapException(); bytes.write(buf, 0, n) }
      }
      Reply(res.code, res.headers.names().associate { it.lowercase() to res.headers(it).joinToString(", ") }, bytes.toString(Charsets.UTF_8.name()))
    } }
  }
}
