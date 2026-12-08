package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.random.Random

class DropTest {
  private val key = Random(1).nextBytes(32)
  private val aad = "sbtl-drop|".toByteArray() + ByteArray(32) { 7 }
  private fun gz(b: ByteArray) = ByteArrayOutputStream().also { GZIPOutputStream(it).use { g -> g.write(b) } }.toByteArray()
  // As the relay protocol seals (pairing.ts seal): nonce(12) ‖ ciphertext ‖ tag(16), AES-256-GCM with the drop's aad
  private fun seal(plain: ByteArray, k: ByteArray = key, a: ByteArray = aad): ByteArray {
    val nonce = Random(2).nextBytes(12)
    val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(k, "AES"), GCMParameterSpec(128, nonce)); c.updateAAD(a)
    return nonce + c.doFinal(plain)
  }

  @Test fun opensAndUnpacksASetup() {
    assertEquals("{\"app\":\"é\"}", Drop.open(seal(gz("{\"app\":\"é\"}".toByteArray())), key, aad, 1000))
  }
  @Test fun refusesATamperedDrop() {
    val s = seal(gz("x".toByteArray())); s[20] = (s[20].toInt() xor 1).toByte()
    assertThrows(Exception::class.java) { Drop.open(s, key, aad, 1000) }
  }
  @Test fun refusesOtherAdditionalData() {
    assertThrows(Exception::class.java) { Drop.open(seal(gz("x".toByteArray())), key, "other".toByteArray(), 1000) }
  }
  @Test fun refusesAShortKeyAndAShortDrop() {
    assertThrows(Exception::class.java) { Drop.open(seal(gz("x".toByteArray())), key.copyOf(16), aad, 1000) }
    assertThrows(Exception::class.java) { Drop.open(ByteArray(20), key, aad, 1000) }
  }
  @Test fun capStopsABomb() {
    assertThrows(Exception::class.java) { Drop.open(seal(gz(ByteArray(100_000))), key, aad, 1000) }
  }
}
