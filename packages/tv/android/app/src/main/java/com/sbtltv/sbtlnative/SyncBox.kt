package com.sbtltv.sbtlnative

import java.nio.ByteBuffer
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// Sync's boxes, sealed and opened natively (packages/mailbox protocol/sync.ts sealBox/openBox): on the stick a 20k-record
// box held the JS thread for ~12 s in JS (AES-GCM, and base64 of the 2 MB plain text). Format: nonce(12) | AES-256-GCM(
// u32be gzip length | gzip | zero padding to 16 KB steps of the sealed size) | tag(16), with the box's additional data.
object SyncBox {
  private const val PAD = 16 * 1024
  private const val OVERHEAD = 12 + 16

  fun open(sealed: ByteArray, key: ByteArray, aad: ByteArray, maxPlain: Int): String {
    require(key.size == 32) { "bad key" }
    require(sealed.size >= OVERHEAD) { "sealed too short" }
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, sealed, 0, 12))
    c.updateAAD(aad)
    val padded = c.doFinal(sealed, 12, sealed.size - 12)
    require(padded.size >= 4) { "bad box" }
    val len = ByteBuffer.wrap(padded, 0, 4).int
    require(len >= 0 && len.toLong() + 4 <= padded.size) { "bad box" }
    return String(Gzip.gunzip(padded.copyOfRange(4, 4 + len), maxPlain), Charsets.UTF_8)
  }

  fun seal(plain: String, key: ByteArray, aad: ByteArray, random: SecureRandom): ByteArray {
    require(key.size == 32) { "bad key" }
    val gz = Gzip.gzip(plain.toByteArray(Charsets.UTF_8))
    val framed = 4 + gz.size
    val total = ((framed + OVERHEAD + PAD - 1) / PAD) * PAD - OVERHEAD
    val padded = ByteArray(total)
    ByteBuffer.wrap(padded, 0, 4).putInt(gz.size)
    System.arraycopy(gz, 0, padded, 4, gz.size)
    val nonce = ByteArray(12).also { random.nextBytes(it) }
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
    c.updateAAD(aad)
    return nonce + c.doFinal(padded)
  }
}
