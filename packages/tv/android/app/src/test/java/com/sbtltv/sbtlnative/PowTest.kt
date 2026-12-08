package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CancellationException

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

  @Test(expected = CancellationException::class) fun solveStopsWhenCancelled() { Pow.solve(input, 64, 0) { true } }
}
