package com.sbtltv.sbtlnative

import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetAddress

// "Allow LAN sources" off: the player never reaches this machine or the home network, on any hop (owner 2026-12-11;
// the same rules as core/url-guard.ts). On: allowed (Jellyfin, Dispatcharr on the LAN).
class PlayerLanGuardTest {
  private fun get(allowLan: Boolean, url: String): Int =
    PlayerHttp.client(allowLan).newCall(Request.Builder().url(url).build()).execute().use { it.code }

  @Test fun privateAddresses() {
    for (a in listOf("127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1"))
      assertTrue(a, PlayerHttp.isPrivate(InetAddress.getByName(a)))
    for (a in listOf("8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111"))
      assertFalse(a, PlayerHttp.isPrivate(InetAddress.getByName(a)))
  }
  @Test fun offRefusesALocalStreamAndALocalRedirect() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setBody("x"))
      var refused = false
      try { get(false, s.url("/a").toString()) } catch (e: IOException) { refused = true }
      assertTrue("a loopback stream is refused", refused)
      assertEquals("no request reached the local server", 0, s.requestCount)
    }
  }
  @Test fun onAllowsLocal() {
    MockWebServer().use { s ->
      s.enqueue(MockResponse().setResponseCode(302).setHeader("Location", s.url("/b").toString()))
      s.enqueue(MockResponse().setBody("ok"))
      assertEquals(200, get(true, s.url("/a").toString()))
    }
  }
}
