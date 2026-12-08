package com.sbtltv.sbtlnative

import java.security.MessageDigest
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicReference

// The relay's proof-of-work (packages/mailbox/src/protocol/pow.ts): SHA-256(input ‖ decimal nonce) with at least `bits`
// leading zero bits. Native because Hermes would take seconds to minutes on the stick.
object Pow {
  fun leadingZeroBits(h: ByteArray): Int {
    var n = 0
    for (b in h) {
      val v = b.toInt() and 0xff
      if (v == 0) { n += 8; continue }
      return n + Integer.numberOfLeadingZeros(v) - 24
    }
    return n
  }

  fun check(input: String, nonce: String, bits: Int): Boolean =
    leadingZeroBits(MessageDigest.getInstance("SHA-256").digest((input + nonce).toByteArray(Charsets.UTF_8))) >= bits

  /** Searches start, start + step, ...; `cancelled` is asked every 16k tries (and before the first). */
  fun solve(input: String, bits: Int, start: Long, step: Int = 1, cancelled: () -> Boolean): String {
    // The input is hashed once (Sha256.Prefix); each try only adds its decimal digits, written into a reused buffer
    val prefix = Sha256.Prefix(input.toByteArray(Charsets.UTF_8))
    val out = ByteArray(32)
    val digits = ByteArray(20)
    var i = start
    var sinceCheck = 0
    while (true) {
      if (sinceCheck == 0 && cancelled()) throw CancellationException("stopped")
      sinceCheck = (sinceCheck + 1) and 0x3FFF
      var v = i
      var p = digits.size
      do { digits[--p] = ('0'.code + (v % 10).toInt()).toByte(); v /= 10 } while (v > 0)
      prefix.finish(digits, p, digits.size - p, out)
      if (leadingZeroBits(out) >= bits) return i.toString()
      i += step
    }
  }

  /**
   * The same search on `threads` threads of `pool` (thread k tries start + k, start + k + threads, ...): the first nonce
   * found stops the others. Any nonce that meets `bits` is as good as another (the relay checks the proof only).
   * Must not run on `pool` itself (it waits for the threads it starts there).
   */
  fun solveParallel(input: String, bits: Int, start: Long, threads: Int, pool: ExecutorService, cancelled: () -> Boolean): String {
    val found = AtomicReference<String?>(null)
    // Set when any part ends without a nonce (stopped or failed): the others stop too, so none outlives this call
    val stop = java.util.concurrent.atomic.AtomicBoolean(false)
    val parts = (0 until threads).map { k ->
      pool.submit(Callable {
        try { solve(input, bits, start + k, threads) { stop.get() || found.get() != null || cancelled() }.also { found.compareAndSet(null, it) } }
        catch (e: Throwable) { stop.set(true); throw e }
      })
    }
    // Every part has ended before this returns; the first failure (other than a stop) is what the caller hears
    var failure: Throwable? = null
    for (p in parts) {
      try { p.get() } catch (e: java.util.concurrent.ExecutionException) { val c = e.cause ?: e; if (failure == null && c !is CancellationException) failure = c }
    }
    found.get()?.let { return it }
    throw failure ?: CancellationException("stopped")
  }
}
