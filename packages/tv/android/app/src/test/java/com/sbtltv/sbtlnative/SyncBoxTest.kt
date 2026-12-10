package com.sbtltv.sbtlnative

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.Base64
import java.util.zip.GZIPInputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class SyncBoxTest {
  // Lines: encKey, aad, plain (base64 of the box's JSON), a box sealed by Node's sealBox (packages/mailbox protocol/sync.ts)
  private val fx = javaClass.classLoader!!.getResource("syncbox-fixture.txt")!!.readText().trim().lines().map { Base64.getDecoder().decode(it) }
  private val key = fx[0]; private val aad = fx[1]; private val plain = String(fx[2], Charsets.UTF_8); private val nodeSealed = fx[3]

  @Test fun opensABoxSealedByNode() { assertEquals(plain, SyncBox.open(nodeSealed, key, aad, 1_000_000)) }

  @Test fun sealsInTheProtocolsFormat() {
    val sealed = SyncBox.seal(plain, key, aad, SecureRandom())
    assertEquals(0, sealed.size % 16384)                           // padded to 16 KB steps, sealed
    // Opened here without SyncBox: nonce(12) | AES-256-GCM(u32be length | gzip | zero padding) | tag(16)
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, sealed, 0, 12)); c.updateAAD(aad)
    val padded = c.doFinal(sealed, 12, sealed.size - 12)
    val len = ByteBuffer.wrap(padded, 0, 4).int
    assertEquals(String(GZIPInputStream(padded.copyOfRange(4, 4 + len).inputStream()).readBytes(), Charsets.UTF_8), plain)
    assertArrayEquals(ByteArray(padded.size - 4 - len), padded.copyOfRange(4 + len, padded.size))
    assertEquals(plain, SyncBox.open(sealed, key, aad, 1_000_000))
  }

  @Test fun freshNonceEachTime() {
    val r = SecureRandom()
    val a = SyncBox.seal(plain, key, aad, r); val b = SyncBox.seal(plain, key, aad, r)
    assertEquals(false, a.copyOfRange(0, 12).contentEquals(b.copyOfRange(0, 12)))
  }

  @Test fun refusesTamperingTheWrongBoxAndTooMuch() {
    val bad = nodeSealed.copyOf(); bad[40] = (bad[40].toInt() xor 1).toByte()
    assertThrows(Exception::class.java) { SyncBox.open(bad, key, aad, 1_000_000) }
    assertThrows(Exception::class.java) { SyncBox.open(nodeSealed, key, "sbtl-box|other".toByteArray(), 1_000_000) }
    assertThrows(Exception::class.java) { SyncBox.open(nodeSealed, key, aad, plain.length - 1) }
    assertThrows(Exception::class.java) { SyncBox.open(ByteArray(20), key, aad, 100) }
  }
}
