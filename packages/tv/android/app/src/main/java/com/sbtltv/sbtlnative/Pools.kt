package com.sbtltv.sbtlnative

import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

// The module's own threads (spec section 2). React Native runs a module's async methods on one serial queue, so a
// 54 MB download there would hold up every file read behind it. Two pools, one per kind of wait: provider requests
// can sit 300 s on a slow panel (sync-vod has 4 in flight), and must never hold up a guide chunk or a sha256.
// One set per process, shared by every runtime (UI, data worker, sync worker).
object Pools {
  const val NET_THREADS = 6
  const val IO_THREADS = 3
  val net: ExecutorService = named("net", NET_THREADS)
  val io: ExecutorService = named("io", IO_THREADS)
  /** The relay's proof-of-work: can run minutes when the relay is busy, so never on io. One knock at a time. */
  val work: ExecutorService = named("work", 1, Thread.MIN_PRIORITY)
  /** Its search threads: every core but one (the UI keeps one), at most 3. Lowest priority (Android: nice 19): a big
   *  Sync box's proof searched for minutes at nice -4 and starved video playback on the stick (2026-12-10). */
  val POW_THREADS = (Runtime.getRuntime().availableProcessors() - 1).coerceIn(1, 3)
  val powSearch: ExecutorService = named("pow", POW_THREADS, Thread.MIN_PRIORITY)
  private fun named(kind: String, n: Int, priority: Int = Thread.NORM_PRIORITY): ExecutorService {
    val c = AtomicInteger(1)
    return Executors.newFixedThreadPool(n) { r -> Thread(r, "sbtl-native-$kind-${c.getAndIncrement()}").apply { isDaemon = true; this.priority = priority } }
  }
}
