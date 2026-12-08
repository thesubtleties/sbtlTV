package com.sbtltv.sbtlnative

import org.junit.Assert.assertArrayEquals
import org.junit.Test
import java.security.MessageDigest
import kotlin.random.Random

class Sha256Test {
  private fun ref(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)

  @Test fun matchesMessageDigestForEveryLengthAroundTheBlockEdges() {
    val r = Random(7)
    for (len in 0..300) {
      val b = ByteArray(len).also { r.nextBytes(it) }
      assertArrayEquals("len $len", ref(b), Sha256.digest(b))
    }
  }

  @Test fun prefixStateThenSuffixEqualsTheWholeHash() {
    val r = Random(11)
    for (prefixLen in listOf(0, 1, 55, 63, 64, 65, 127, 128, 131, 200)) for (suffixLen in listOf(0, 1, 6, 15, 55, 56, 64, 70)) {
      val p = ByteArray(prefixLen).also { r.nextBytes(it) }; val s = ByteArray(suffixLen).also { r.nextBytes(it) }
      val pre = Sha256.Prefix(p)
      val out = ByteArray(32)
      pre.finish(s, 0, s.size, out)
      assertArrayEquals("prefix $prefixLen suffix $suffixLen", ref(p + s), out)
    }
  }
}
