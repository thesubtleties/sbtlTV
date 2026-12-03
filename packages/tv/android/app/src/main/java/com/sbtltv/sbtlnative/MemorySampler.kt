package com.sbtltv.sbtlnative

import java.io.File

// The app's memory, measured from its own thread (spec section 4). The UI and both workers live in one process, so
// /proc/self covers all of them; a JS timer on the UI thread could not, and it stops while that thread is blocked,
// which is exactly when the peaks happen. One stage at a time: begin(stage) ... end() gives that stage's peak.
// smaps_rollup (kernel 4.14+, the stick has 5.10) is one kernel sum per read, cheap enough for every 100 ms.
class MemorySampler(
  private val read: () -> Reading?,
  private val intervalMs: Long = 100,
  private val maxRunMs: Long = 60 * 60_000,   // a stage nobody ends stops sampling after an hour
) {
  data class Reading(val pssKb: Long, val rssKb: Long)
  data class Result(val stage: String, val peakPssKb: Long, val peakRssKb: Long, val lastPssKb: Long, val samples: Int)

  private val lock = Object()
  private var stage = ""
  private var peakPss = -1L; private var peakRss = -1L; private var lastPss = -1L; private var samples = 0
  private var thread: Thread? = null

  fun begin(name: String) {
    stopThread()
    synchronized(lock) { stage = name; peakPss = -1; peakRss = -1; lastPss = -1; samples = 0 }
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
  fun end(): Result {
    stopThread()
    return synchronized(lock) {
      Result(stage, peakPss, peakRss, lastPss, samples).also { stage = ""; peakPss = -1; peakRss = -1; lastPss = -1; samples = 0 }
    }
  }

  fun running(): Boolean = synchronized(lock) { thread != null }

  // One reading into the current stage (the thread calls this; tests call it directly). A failed read is skipped.
  fun sampleOnce() {
    val r = try { read() } catch (e: Exception) { null } ?: return
    synchronized(lock) {
      peakPss = maxOf(peakPss, r.pssKb); peakRss = maxOf(peakRss, r.rssKb); lastPss = r.pssKb; samples++
    }
  }

  // Interrupt and wait: after end() returns, no read of the old stage is still in flight.
  private fun stopThread() {
    val t = synchronized(lock) { thread.also { thread = null } } ?: return
    t.interrupt(); t.join(1000)
  }

  companion object {
    // Pss and Rss lines only ("Pss_Anon:", "SwapPss:" are other lines). Null when Pss is missing.
    fun parseRollup(text: String): Reading? {
      var pss: Long? = null; var rss: Long? = null
      for (line in text.lineSequence()) {
        val l = line.trimStart()
        if (l.startsWith("Pss:")) pss = kb(l) else if (l.startsWith("Rss:")) rss = kb(l)
      }
      return pss?.let { Reading(it, rss ?: -1) }
    }
    private fun kb(line: String) = line.substringAfter(':').trim().substringBefore(' ').toLongOrNull()

    fun readProcSelf(): Reading? = try { parseRollup(File("/proc/self/smaps_rollup").readText()) } catch (e: Exception) { null }

    // One per process, shared by every runtime's module instance (like Pools).
    val process = MemorySampler(::readProcSelf)
  }
}
