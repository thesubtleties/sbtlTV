package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

// Stop tests have timeouts: a broken stop must fail CI, not hang it.
class PowTest {
  // Vectors computed with Node (packages/mailbox/src/protocol/pow.ts rules): first nonce from 0 with >= bits leading zero bits.
  private val input = "sbtl-pow2|1.0.0|ch|/v1/knock|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|"

  @Test fun matchesNodeVectors() {
    assertEquals("145", Pow.solve(input, 8, 0) { false })
    assertEquals("843", Pow.solve(input, 12, 0) { false })
    assertEquals("44136", Pow.solve(input, 16, 0) { false })
  }

  @Test fun checkAgrees() {
    assertTrue(Pow.check(input, "843", 12))
    assertFalse(Pow.check(input, "842", 12))
  }

  @Test fun stepSearchesEveryNth() {
    // From 843 with step 2 the first hit is 843 itself; from 844 with step 2 it must skip 843
    assertEquals("843", Pow.solve(input, 12, 843, 2) { false })
    assertTrue(Pow.solve(input, 12, 844, 2) { false }.toLong() % 2 == 0L)
  }

  @Test fun parallelFindsAValidNonce() {
    val pool = Executors.newFixedThreadPool(3)
    try {
      for (bits in listOf(8, 12, 16)) assertTrue(Pow.check(input, Pow.solveParallel(input, bits, 0, 3, pool) { false }, bits))
      // One thread is the plain search
      assertEquals("843", Pow.solveParallel(input, 12, 0, 1, pool) { false })
    } finally { pool.shutdownNow() }
  }

  @Test(expected = CancellationException::class, timeout = 10_000) fun parallelStopsWhenCancelled() {
    val pool = Executors.newFixedThreadPool(3)
    try { Pow.solveParallel(input, 64, 0, 3, pool) { true } } finally { pool.shutdownNow() }
  }

  @Test(expected = CancellationException::class, timeout = 10_000) fun solveStopsWhenCancelled() { Pow.solve(input, 64, 0) { true } }

  // The pool's threads are free again once every search part has ended: probes submitted after run promptly.
  // Each probe waits until all three are running at once, so they only finish when all three threads are free.
  private fun poolIsFree(pool: java.util.concurrent.ExecutorService): Boolean {
    val together = java.util.concurrent.CountDownLatch(3)
    val probes = (1..3).map { pool.submit(java.util.concurrent.Callable { together.countDown(); together.await(2, TimeUnit.SECONDS) }) }
    return try { probes.all { it.get(3, TimeUnit.SECONDS) } } catch (e: Exception) { false }
  }

  @Test(timeout = 10_000) fun aCancelMidSearchFreesEveryThread() {
    val pool = Executors.newFixedThreadPool(3); val runner = Executors.newSingleThreadExecutor()
    try {
      val stop = AtomicBoolean(false)
      val search = runner.submit<String> { Pow.solveParallel(input, 64, 0, 3, pool) { stop.get() } }
      Thread.sleep(150)   // well into the search
      stop.set(true)
      assertThrows(Exception::class.java) { search.get(2, TimeUnit.SECONDS) }
      assertTrue("search threads still running", poolIsFree(pool))
    } finally { pool.shutdownNow(); runner.shutdownNow() }
  }

  @Test(timeout = 10_000) fun onePartFailingStopsTheOthers() {
    val pool = Executors.newFixedThreadPool(3)
    try {
      val calls = AtomicInteger(0)
      // The first check (one thread) fails; the others would otherwise search 64 bits for ever
      assertThrows(Exception::class.java) { Pow.solveParallel(input, 64, 0, 3, pool) { if (calls.incrementAndGet() == 1) throw IllegalStateException("broken") else false } }
      assertTrue("search threads still running", poolIsFree(pool))
    } finally { pool.shutdownNow() }
  }
}
