package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class MemorySamplerTest {
  // Step-by-step tests: an interval no test reaches, so only begin() and sampleOnce() read.
  private val manual = 60_000L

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

  @Test fun `reads Pss, SwapPss and Rss from the rollup, not Pss_Anon`() {
    assertEquals(MemorySampler.Reading(pssKb = 985, rssKb = 3520, swapPssKb = 0), MemorySampler.parseRollup(stickRollup))
    // The stick has zram swap: an app's swapped-out pages count (Debug.MemoryInfo.getTotalPss adds them too).
    val swapped = stickRollup.replace("SwapPss:               0 kB", "SwapPss:            4096 kB")
    assertEquals(MemorySampler.Reading(pssKb = 985, rssKb = 3520, swapPssKb = 4096), MemorySampler.parseRollup(swapped))
  }

  @Test fun `the stage peak is Pss plus SwapPss, with both parts kept`() {
    val reads = listOf(MemorySampler.Reading(100, 150, 50), MemorySampler.Reading(120, 160, 10), MemorySampler.Reading(80, 100, 90))
    val i = AtomicInteger(0)
    val s = MemorySampler({ reads[minOf(i.getAndIncrement(), reads.size - 1)] }, intervalMs = manual)
    s.begin("swap"); repeat(2) { s.sampleOnce() }
    val r = s.end()
    assertEquals(170, r.peakPssKb)        // 80 + 90 (the largest sum, not 120 + 90)
    assertEquals(120, r.peakRamPssKb); assertEquals(90, r.peakSwapPssKb); assertEquals(170, r.lastPssKb)
    assertTrue(r.maxReadUs >= 0)
  }

  @Test fun `a rollup without Pss is no reading`() {
    assertNull(MemorySampler.parseRollup("Rss: 10 kB\n"))
    assertNull(MemorySampler.parseRollup(""))
  }

  private fun fixed(vararg pss: Long): () -> MemorySampler.Reading? {
    val i = AtomicInteger(0)
    return { val p = pss[minOf(i.getAndIncrement(), pss.size - 1)]; MemorySampler.Reading(p, p * 2) }
  }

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
    val s = MemorySampler({ val n = reads.incrementAndGet(); ticks.countDown(); MemorySampler.Reading(n.toLong(), 1) }, intervalMs = 5)
    s.begin("t")
    assertTrue(ticks.await(5, TimeUnit.SECONDS))
    val r = s.end()
    assertTrue(r.samples >= 5); assertEquals(r.peakPssKb, r.lastPssKb)
    assertFalse(s.running())
    val after = reads.get(); Thread.sleep(50)
    assertEquals(after, reads.get())
  }

  @Test fun `end waits for a read in flight, so nothing reads after it returns`() {
    val entered = CountDownLatch(1); val release = AtomicBoolean(false); val reads = AtomicInteger(0)
    val s = MemorySampler({
      if (reads.incrementAndGet() == 2) { entered.countDown(); while (!release.get()) Thread.onSpinWait() }   // ignores interrupts
      MemorySampler.Reading(1, 1)
    }, intervalMs = 1)
    s.begin("slow read")
    assertTrue(entered.await(5, TimeUnit.SECONDS))
    Thread { Thread.sleep(150); release.set(true) }.start()
    val t0 = System.nanoTime(); s.end(); val waitedMs = (System.nanoTime() - t0) / 1_000_000
    assertTrue("end returned after $waitedMs ms, before the read finished", waitedMs >= 100)
    val after = reads.get(); Thread.sleep(50)
    assertEquals(after, reads.get())
  }

  // A read that blocks interruptibly: end()'s interrupt lands inside it. Swallowing that would clear the flag and keep
  // the thread sampling (end would wait its full 1 s join and return with the thread still alive).
  @Test fun `an interrupt inside a read still stops the thread`() {
    val before = liveSamplerThreads()
    val reads = AtomicInteger(0); val inRead = CountDownLatch(1)
    val s = MemorySampler({
      if (reads.incrementAndGet() >= 2) { inRead.countDown(); Thread.sleep(10_000) }
      MemorySampler.Reading(1, 1)
    }, intervalMs = 1)
    s.begin("x")
    assertTrue(inRead.await(5, TimeUnit.SECONDS))
    val t0 = System.nanoTime(); s.end(); val ms = (System.nanoTime() - t0) / 1_000_000
    assertTrue("end took $ms ms", ms < 500)
    assertEquals(before, liveSamplerThreads())
  }

  @Test fun `begin and end from two threads leave at most one sampling thread`() {
    val before = liveSamplerThreads()
    val s = MemorySampler({ MemorySampler.Reading(1, 1) }, intervalMs = 1)
    val threads = (1..8).map { n -> Thread { repeat(50) { if (n % 2 == 0) s.begin("t$n") else s.end() } } }
    threads.forEach { it.start() }; threads.forEach { it.join() }
    s.end()
    assertFalse(s.running())
    assertEquals(before, liveSamplerThreads())
  }

  private fun liveSamplerThreads(): Int {
    Thread.sleep(20)   // a thread that just left its loop finishes exiting
    return Thread.getAllStackTraces().keys.count { it.name == "sbtl-native-memory" && it.isAlive }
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
