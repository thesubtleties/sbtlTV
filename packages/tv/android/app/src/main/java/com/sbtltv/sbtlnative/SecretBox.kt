package com.sbtltv.sbtlnative

import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// AES-256-GCM: iv(12) ‖ ciphertext ‖ tag(16). The key may be a Keystore key (the cipher picks the iv).
object SecretBox {
  fun seal(key: SecretKey, plain: ByteArray): ByteArray {
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, key)
    val iv = c.iv
    require(iv.size == 12) { "unexpected iv" }
    return iv + c.doFinal(plain)
  }

  fun open(key: SecretKey, sealed: ByteArray): ByteArray {
    require(sealed.size >= 28) { "too short" }
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, 12))
    return c.doFinal(sealed, 12, sealed.size - 12)
  }
}
