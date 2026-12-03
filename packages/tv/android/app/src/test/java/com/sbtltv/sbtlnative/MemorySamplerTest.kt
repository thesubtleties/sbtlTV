package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MemorySamplerTest {
  // `adb shell cat /proc/self/smaps_rollup` on the Fire TV Stick 4K Plus (kernel 5.10, Fire OS / Android 11).
  private val stickRollup = """
    0d3eb000-ffff1000 ---p 00000000 00:00 0                                  [rollup]
    Rss:                3520 kB
    Pss:                 985 kB
    Pss_Anon:            568 kB
    Pss_File:            416 kB
    Pss_Shmem:             0 kB
    Shared_Clean:       2424 kB
    Private_Dirty:       568 kB
    Swap:                  0 kB
    SwapPss:               0 kB
  """.trimIndent()

  @Test fun `reads Pss and Rss from the rollup, not Pss_Anon or SwapPss`() {
    assertEquals(MemorySampler.Reading(pssKb = 985, rssKb = 3520), MemorySampler.parseRollup(stickRollup))
  }

  @Test fun `a rollup without Pss is no reading`() {
    assertNull(MemorySampler.parseRollup("Rss: 10 kB\n"))
    assertNull(MemorySampler.parseRollup(""))
  }

  private fun fixed(vararg pss: Long): () -> MemorySampler.Reading? {
    val i = AtomicInteger(0)
    return { val p = pss[minOf(i.getAndIncrement(), pss.size - 1)]; MemorySampler.Reading(p, p * 2) }
  }

  // Step-by-step tests: an interval no test reaches, so only begin() and sampleOnce() read.
  private val manual = 60_000L

  @Test fun `peak and last across samples of one stage`() {
    val s = MemorySampler(fixed(100, 300, 200), intervalMs = manual)
    s.begin("vod")   // reads 100
    repeat(2) { s.sampleOnce() }
    val r = s.end()
    assertEquals("vod", r.stage); assertEquals(300, r.peakPssKb); assertEquals(600, r.peakRssKb)
    assertEquals(200, r.lastPssKb); assertEquals(3, r.samples)
  }

  @Test fun `begin takes a first sample and resets the previous stage's peak`() {
    val s = MemorySampler(fixed(500, 100), intervalMs = manual)
    s.begin("a"); s.end()
    s.begin("b")   // reads 100
    val r = s.end()
    assertEquals("b", r.stage); assertEquals(100, r.peakPssKb); assertEquals(1, r.samples)
  }

  @Test fun `end without begin is an empty result`() {
    val r = MemorySampler(fixed(1), intervalMs = manual).end()
    assertEquals("", r.stage); assertEquals(0, r.samples); assertEquals(-1, r.peakPssKb)
  }

  @Test fun `failed reads are skipped, not counted`() {
    val reads = AtomicInteger(0)
    val s = MemorySampler({ if (reads.getAndIncrement() % 2 == 0) null else MemorySampler.Reading(7, 8) }, intervalMs = manual)
    s.begin("x"); repeat(3) { s.sampleOnce() }   // null, ok, null, ok
    val r = s.end()
    assertEquals(7, r.peakPssKb); assertEquals(2, r.samples)
  }

  @Test fun `the thread samples on its own until end, then stops`() {
    val ticks = CountDownLatch(5)
    val reads = AtomicInteger(0)
    val s = MemorySampler({ reads.incrementAndGet(); ticks.countDown(); MemorySampler.Reading(reads.get().toLong(), 1) }, intervalMs = 5)
    s.begin("t")
    assertTrue(ticks.await(5, TimeUnit.SECONDS))
    val r = s.end()
    assertTrue(r.samples >= 5); assertEquals(r.peakPssKb, r.lastPssKb)
    assertFalse(s.running())
    val after = reads.get(); Thread.sleep(50)
    assertEquals(after, reads.get())
  }

  @Test fun `the thread stops itself after maxRunMs without an end`() {
    val s = MemorySampler(fixed(1), intervalMs = 2, maxRunMs = 30)
    s.begin("forgotten")
    val deadline = System.currentTimeMillis() + 5000
    while (s.running() && System.currentTimeMillis() < deadline) Thread.sleep(5)
    assertFalse(s.running())
    assertEquals("forgotten", s.end().stage)   // the peak so far is still there
  }
}
