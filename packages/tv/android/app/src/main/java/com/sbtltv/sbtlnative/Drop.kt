package com.sbtltv.sbtlnative

import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// A received setup's drop, opened natively: on the stick a 2 MB drop took ~27 s of the JS thread in JS (base64 9.5 s,
// AES-GCM 15.8 s, re-encode 2 s). Same format and checks as pairing.ts open(): nonce(12) ‖ ciphertext ‖ tag(16),
// AES-256-GCM with the knock's additional data; then the setup's gzip, capped.
object Drop {
  fun open(sealed: ByteArray, key: ByteArray, aad: ByteArray, maxBytes: Int): String {
    require(key.size == 32) { "bad key" }
    require(sealed.size >= 28) { "sealed too short" }
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, sealed, 0, 12))
    c.updateAAD(aad)
    return Gzip.text(c.doFinal(sealed, 12, sealed.size - 12), maxBytes)
  }
}
