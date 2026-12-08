package com.sbtltv.sbtlnative

import java.security.MessageDigest
import java.util.concurrent.CancellationException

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

  /** Searches from `start` upwards; `cancelled` is asked every 16k tries (and before the first). */
  fun solve(input: String, bits: Int, start: Long, cancelled: () -> Boolean): String {
    val md = MessageDigest.getInstance("SHA-256")
    val prefix = input.toByteArray(Charsets.UTF_8)
    var i = start
    var sinceCheck = 0
    while (true) {
      if (sinceCheck == 0 && cancelled()) throw CancellationException("stopped")
      sinceCheck = (sinceCheck + 1) and 0x3FFF
      md.update(prefix)
      if (leadingZeroBits(md.digest(i.toString().toByteArray(Charsets.US_ASCII))) >= bits) return i.toString()
      i++
    }
  }
}
