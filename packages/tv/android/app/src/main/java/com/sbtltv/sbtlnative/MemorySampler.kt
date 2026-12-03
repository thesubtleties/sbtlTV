package com.sbtltv.sbtlnative

import java.io.File

// The app's memory, measured from its own thread (spec section 4). The UI and both workers live in one process, so
// /proc/self covers all of them; a JS timer on the UI thread could not, and it stops while that thread is blocked,
// which is exactly when the peaks happen. One stage at a time: begin(stage) ... end() gives that stage's peak.
// smaps_rollup (kernel 4.14+, the stick has 5.10) is one kernel sum per read; each read's time is kept (maxReadUs),
// so its own cost stays visible. The stick swaps to zram: swapped-out pages count (Pss + SwapPss), as
// Debug.MemoryInfo.getTotalPss counts them.
class MemorySampler(
  private val read: () -> Reading?,
  private val intervalMs: Long = 100,
  private val maxRunMs: Long = 60 * 60_000,   // a stage nobody ends stops sampling after an hour
) {
  data class Reading(val pssKb: Long, val rssKb: Long, val swapPssKb: Long = 0) {
    val totalPssKb get() = pssKb + swapPssKb
  }
  // peakPssKb / lastPssKb: Pss + SwapPss. The parts' peaks are each their own maximum (not from the same sample).
  data class Result(
    val stage: String, val peakPssKb: Long, val peakRamPssKb: Long, val peakSwapPssKb: Long, val peakRssKb: Long,
    val lastPssKb: Long, val samples: Int, val maxReadUs: Long,
  )

  private val control = Object()   // begin/end one at a time; the sampling thread never takes it
  private val lock = Object()      // the stage's numbers and the thread handle
  private var stage = ""
  private var peakPss = -1L; private var peakRam = -1L; private var peakSwap = -1L; private var peakRss = -1L
  private var lastPss = -1L; private var samples = 0; private var maxReadUs = -1L
  private var thread: Thread? = null

  private fun resetLocked(name: String) {
    stage = name; peakPss = -1; peakRam = -1; peakSwap = -1; peakRss = -1; lastPss = -1; samples = 0; maxReadUs = -1
  }

  fun begin(name: String) = synchronized(control) {
    stopThread()
    synchronized(lock) { resetLocked(name) }
    sampleOnce()
    val startedAt = System.nanoTime()
    val t = Thread({
      try {
        while (!Thread.currentThread().isInterrupted) {
          Thread.sleep(intervalMs)
          if ((System.nanoTime() - startedAt) / 1_000_000 > maxRunMs) break
          sampleOnce()
        }
      } catch (e: InterruptedException) { /* end() */ }
      synchronized(lock) { if (thread === Thread.currentThread()) thread = null }
    }, "sbtl-native-memory").apply { isDaemon = true }
    synchronized(lock) { thread = t }
    t.start()
  }

  // The stage's peak so far; sampling stops. Without a begin: an empty result (stage "", samples 0).
  fun end(): Result = synchronized(control) {
    stopThread()
    synchronized(lock) {
      Result(stage, peakPss, peakRam, peakSwap, peakRss, lastPss, samples, maxReadUs).also { resetLocked("") }
    }
  }

  fun running(): Boolean = synchronized(lock) { thread != null }

  // One reading into the current stage (the thread calls this; tests call it directly). A failed read is skipped.
  fun sampleOnce() {
    val t0 = System.nanoTime()
    val r = try { read() } catch (e: InterruptedException) {
      Thread.currentThread().interrupt()   // end() asked the thread to stop: keep the flag for its loop
      null
    } catch (e: Exception) { null } ?: return
    val us = (System.nanoTime() - t0) / 1000
    synchronized(lock) {
      peakPss = maxOf(peakPss, r.totalPssKb); peakRam = maxOf(peakRam, r.pssKb); peakSwap = maxOf(peakSwap, r.swapPssKb)
      peakRss = maxOf(peakRss, r.rssKb); lastPss = r.totalPssKb; samples++; maxReadUs = maxOf(maxReadUs, us)
    }
  }

  // Interrupt and wait: after end() returns, no read of the old stage is still in flight.
  private fun stopThread() {
    val t = synchronized(lock) { thread.also { thread = null } } ?: return
    t.interrupt(); t.join(1000)
  }

  companion object {
    // Pss, SwapPss and Rss lines only ("Pss_Anon:" etc. are other lines). Null when Pss is missing.
    fun parseRollup(text: String): Reading? {
      var pss: Long? = null; var rss: Long? = null; var swapPss: Long? = null
      for (line in text.lineSequence()) {
        val l = line.trimStart()
        when {
          l.startsWith("Pss:") -> pss = kb(l)
          l.startsWith("SwapPss:") -> swapPss = kb(l)
          l.startsWith("Rss:") -> rss = kb(l)
        }
      }
      return pss?.let { Reading(it, rss ?: -1, swapPss ?: 0) }
    }
    private fun kb(line: String) = line.substringAfter(':').trim().substringBefore(' ').toLongOrNull()

    fun readProcSelf(): Reading? = try { parseRollup(File("/proc/self/smaps_rollup").readText()) } catch (e: Exception) { null }

    // One per process, shared by every runtime's module instance (like Pools).
    val process = MemorySampler(::readProcSelf)
  }
}
