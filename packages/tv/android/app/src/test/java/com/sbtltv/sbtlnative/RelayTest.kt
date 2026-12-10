package com.sbtltv.sbtlnative

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RelayTest {
  @Test fun passesRequestAndReplyThrough() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(428).addHeader("x-sbtltv-pow-bits", "22").setBody("{\"error\":\"pow\"}"))
      val origin = s.url("/").toString().trimEnd('/')
      val r = Relay.request("PUT", "$origin/v1/groups/g/boxes/d", mapOf("content-type" to "application/json", "x-sbtltv-version" to "1.0.0"), "{\"sealed\":\"QQ==\"}", 1000, origin)
      val got = s.takeRequest()
      assertEquals("PUT", got.method); assertEquals("/v1/groups/g/boxes/d", got.path)
      assertEquals("1.0.0", got.getHeader("x-sbtltv-version")); assertEquals("{\"sealed\":\"QQ==\"}", got.body.readUtf8())
      assertEquals(428, r.status); assertEquals("22", r.headers["x-sbtltv-pow-bits"]); assertEquals("{\"error\":\"pow\"}", r.text)
    }
  }
  @Test fun bodylessMethodsAndEmptyReplies() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(204)); s.enqueue(MockResponse().setBody("ok"))
      val origin = s.url("/").toString().trimEnd('/')
      assertEquals("", Relay.request("DELETE", "$origin/x", emptyMap(), null, 100, origin).text)
      assertEquals("ok", Relay.request("GET", "$origin/y", emptyMap(), null, 100, origin).text)
      assertEquals(0L, s.takeRequest().bodySize); assertEquals("GET", s.takeRequest().method)
    }
  }
  @Test fun redirectNotFollowed() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "http://elsewhere/"))
      val origin = s.url("/").toString().trimEnd('/')
      assertEquals(302, Relay.request("GET", "$origin/a", emptyMap(), null, 100, origin).status)
      assertEquals(1, s.requestCount)
    }
  }
  @Test fun replyCapped() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x".repeat(200)))
      val origin = s.url("/").toString().trimEnd('/')
      assertThrows(SizeCapException::class.java) { Relay.request("GET", "$origin/a", emptyMap(), null, 100, origin) }
    }
  }
  @Test fun onlyTheRelaysAddress() {
    assertThrows(IllegalArgumentException::class.java) { Relay.request("GET", "http://other.example/v1", emptyMap(), null, 100, "http://127.0.0.1:8787") }
    assertThrows(IllegalArgumentException::class.java) { Relay.request("GET", "http://127.0.0.1:8787.evil.example/v1", emptyMap(), null, 100, "http://127.0.0.1:8787") }
    assertThrows(IllegalArgumentException::class.java) { Relay.request("GET", "https://relay.sbtltv.com@evil.example/v1", emptyMap(), null, 100, "https://relay.sbtltv.com") }
    assertThrows(IllegalArgumentException::class.java) { Relay.request("GET", "http://127.0.0.1:9999/v1", emptyMap(), null, 100, "http://127.0.0.1:8787") }
    assertThrows(IllegalArgumentException::class.java) { Relay.request("GET", "http://relay.sbtltv.com/v1", emptyMap(), null, 100, "https://relay.sbtltv.com") }
    assertThrows(IllegalArgumentException::class.java) { Relay.request("GET", "https://u:p@relay.sbtltv.com/v1", emptyMap(), null, 100, "https://relay.sbtltv.com") }
  }
  @Test fun postWithoutABodySendsAnEmptyOne() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(204))
      val origin = s.url("/").toString().trimEnd('/')
      assertEquals(204, Relay.request("POST", "$origin/v1/ring/t/cancel", emptyMap(), null, 100, origin).status)
      assertEquals(0L, s.takeRequest().bodySize)
    }
  }
  @Test fun aRelayThatNeverAnswersEndsTheCall() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.NO_RESPONSE))
      val origin = s.url("/").toString().trimEnd('/')
      val t = System.nanoTime()
      assertThrows(java.io.IOException::class.java) { Relay.request("GET", "$origin/a", emptyMap(), null, 100, origin, callTimeoutMs = 500) }
      assertEquals(true, (System.nanoTime() - t) / 1_000_000 < 5_000)
    }
  }
}
