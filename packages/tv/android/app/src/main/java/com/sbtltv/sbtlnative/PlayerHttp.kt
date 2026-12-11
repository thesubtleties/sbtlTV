package com.sbtltv.sbtlnative

import androidx.media3.datasource.DataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.Dns
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import java.io.IOException
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.util.concurrent.TimeUnit

// The player's HTTP stack: providers redirect streams (load balancers), so redirects are followed here, unlike the
// provider API client (Transfers: one hop, the loop in TS). No User-Agent is set: OkHttp's own goes out, as the TV's
// other provider calls (owner 2026-12-01).
// "Allow LAN sources" off: no hop may reach this machine or the home network (the rules of core/url-guard.ts, checked on
// the address actually used: a name resolving to a private address is refused before connecting, a private address
// written in the URL before any request is sent). On: allowed (Jellyfin, Dispatcharr on the LAN; owner 2026-12-11).
object PlayerHttp {
  private val base: OkHttpClient = OkHttpClient.Builder().followRedirects(true).followSslRedirects(true)
    .connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()

  fun isPrivate(a: InetAddress): Boolean {
    if (a.isLoopbackAddress || a.isAnyLocalAddress || a.isLinkLocalAddress || a.isSiteLocalAddress) return true
    val b = a.address
    if (a is Inet4Address) { val x = b[0].toInt() and 0xff; val y = b[1].toInt() and 0xff; return x == 0 || (x == 100 && y in 64..127) }
    if (a is Inet6Address) return (b[0].toInt() and 0xfe) == 0xfc   // unique local fc00::/7
    return false
  }
  private val guardedDns = object : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
      val all = Dns.SYSTEM.lookup(hostname)
      if (all.any(::isPrivate)) throw IOException("local network access is disabled")
      return all
    }
  }
  private val guard = Interceptor { chain ->
    val a = chain.connection()?.route()?.socketAddress?.address
    if (a == null || isPrivate(a)) throw IOException("local network access is disabled")
    chain.proceed(chain.request())
  }
  private val guarded: OkHttpClient = base.newBuilder().dns(guardedDns).addNetworkInterceptor(guard).build()

  fun client(allowLan: Boolean): OkHttpClient = if (allowLan) base else guarded
  fun dataSourceFactory(allowLan: Boolean): DataSource.Factory = OkHttpDataSource.Factory(client(allowLan))
}
