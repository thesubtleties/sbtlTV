package com.sbtltv.sbtlnative

import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

// The module's own threads for slow calls (spec section 2): React Native runs a module's async methods on one serial
// queue, so a 54 MB download there would hold up every file read behind it. One pool per process, shared by every
// runtime (UI, data worker, sync worker in PR C).
object Pools {
  private val n = AtomicInteger(1)
  val io: ExecutorService = Executors.newFixedThreadPool(4) { r -> Thread(r, "sbtl-native-io-${n.getAndIncrement()}").apply { isDaemon = true } }
}
