package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class PoolsTest {
  private fun priorityOn(pool: java.util.concurrent.ExecutorService): Int = pool.submit<Int> { Thread.currentThread().priority }.get(2, TimeUnit.SECONDS)

  // Proof-of-work can search for minutes (a big Sync box); on the stick it starved video playback at nice -4 (2026-12-10).
  // Android maps MIN_PRIORITY to nice 19: playback, the UI and data work always come first.
  @Test fun `proof-of-work runs at the lowest priority, other work at normal`() {
    assertEquals(Thread.MIN_PRIORITY, priorityOn(Pools.powSearch))
    assertEquals(Thread.MIN_PRIORITY, priorityOn(Pools.work))
    assertEquals(Thread.NORM_PRIORITY, priorityOn(Pools.net))
    assertEquals(Thread.NORM_PRIORITY, priorityOn(Pools.io))
  }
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
