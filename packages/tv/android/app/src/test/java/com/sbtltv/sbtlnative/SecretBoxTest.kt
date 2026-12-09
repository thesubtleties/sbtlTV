package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import javax.crypto.KeyGenerator

class SecretBoxTest {
  private fun key() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

  @Test fun roundTrip() { val k = key(); assertEquals("héllo", String(SecretBox.open(k, SecretBox.seal(k, "héllo".toByteArray())))) }
  @Test fun wrongKeyFails() { val s = SecretBox.seal(key(), "x".toByteArray()); assertThrows(Exception::class.java) { SecretBox.open(key(), s) } }
  @Test fun truncatedFails() { val k = key(); val s = SecretBox.seal(k, "x".toByteArray()); assertThrows(Exception::class.java) { SecretBox.open(k, s.copyOf(20)) } }
}
