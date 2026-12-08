package com.sbtltv.sbtlnative

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

// The key that seals the TV's secrets (logins, provider addresses, API keys): AES-256-GCM, non-exportable, in the
// Android Keystore. Device only; JVM tests use SecretBox with a software key.
object Vault {
  private const val ALIAS = "sbtl-secrets-v1"
  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  @Synchronized fun key(): SecretKey {
    (store().getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    g.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
    )
    return g.generateKey()
  }

  /** The key if there is one (opening never makes a new one: no key means what was sealed is lost). */
  @Synchronized fun existingKey(): SecretKey? = store().getKey(ALIAS, null) as? SecretKey

  /** Errors that prove a box can't be opened again (anything else, like the keystore not being ready, might pass). */
  fun provesLoss(e: Throwable): Boolean = e is javax.crypto.AEADBadTagException || e is java.security.UnrecoverableKeyException ||
    e is android.security.keystore.KeyPermanentlyInvalidatedException || e is IllegalArgumentException

  /** Forgets the key (what is sealed with it can't be opened again); the next key() makes a new one. */
  @Synchronized fun reset() { store().deleteEntry(ALIAS) }
}
