package com.sbtltv.sbtlnative

import androidx.media3.datasource.DataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

// The player's HTTP stack: providers redirect streams (load balancers), so redirects are followed here, unlike the
// provider API client (Transfers: one hop, the loop in TS). No User-Agent is set: OkHttp's own goes out, as the TV's
// other provider calls (owner 2026-12-01).
object PlayerHttp {
  val client: OkHttpClient = OkHttpClient.Builder().followRedirects(true).followSslRedirects(true)
    .connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()
  fun dataSourceFactory(): DataSource.Factory = OkHttpDataSource.Factory(client)
}
