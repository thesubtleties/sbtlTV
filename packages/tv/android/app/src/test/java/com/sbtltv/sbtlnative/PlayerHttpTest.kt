package com.sbtltv.sbtlnative

import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerHttpTest {
  @Test fun followsRedirectsAndKeepsOkHttpsOwnUserAgent() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(302).setHeader("Location", s.url("/b").toString()))
      s.enqueue(MockResponse().setBody("ok"))
      PlayerHttp.client(true).newCall(Request.Builder().url(s.url("/a")).build()).execute().use { assertEquals("ok", it.body!!.string()) }
      s.takeRequest()
      val second = s.takeRequest()
      assertEquals("/b", second.path)
      assertTrue(second.getHeader("User-Agent")!!.startsWith("okhttp/"))
    }
  }
}
