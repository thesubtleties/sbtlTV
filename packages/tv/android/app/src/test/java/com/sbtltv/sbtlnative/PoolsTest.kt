package com.sbtltv.sbtlnative

import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class PoolsTest {
  @Test fun `a slow call does not hold up another one`() {
    val release = CountDownLatch(1); val second = CountDownLatch(1)
    Pools.io.execute { release.await(5, TimeUnit.SECONDS) }   // a 54 MB download, say
    Pools.io.execute { second.countDown() }                    // a small read
    assertTrue("second call ran while the first was blocked", second.await(2, TimeUnit.SECONDS))
    release.countDown()
  }
  @Test fun `a file read finishes while every network thread waits`() {
    val release = CountDownLatch(1); val read = CountDownLatch(1)
    repeat(Pools.NET_THREADS) { Pools.net.execute { release.await(5, TimeUnit.SECONDS) } }  // 4 VOD lists + quick lane, say
    Pools.io.execute { read.countDown() }                                                   // a guide chunk
    assertTrue("io read ran while net was full", read.await(2, TimeUnit.SECONDS))
    release.countDown()
  }
}
