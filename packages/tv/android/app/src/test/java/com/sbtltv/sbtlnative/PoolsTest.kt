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
}
