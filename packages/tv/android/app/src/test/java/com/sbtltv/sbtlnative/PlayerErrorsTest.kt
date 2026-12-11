package com.sbtltv.sbtlnative

import androidx.media3.common.PlaybackException
import org.junit.Assert.assertEquals
import org.junit.Test

// PlaybackException and InvalidResponseCodeException need Android's clock and Uri (not on the JVM): the cause walk is
// checked on the stick; the mapping is tested here.
class PlayerErrorsTest {
  private val bad = PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS

  @Test fun httpStatusIsKept() {
    assertEquals(PlayerError("http", 403), PlayerErrors.kindOf(bad, 403))
    assertEquals(PlayerError("http", 404), PlayerErrors.kindOf(bad, 404))
  }
  @Test fun providerLimitIsItsOwnKind() {
    // Xtream panels answer 458 or 509 when the account is at its stream limit
    assertEquals(PlayerError("limit", 458), PlayerErrors.kindOf(bad, 458))
    assertEquals(PlayerError("limit", 509), PlayerErrors.kindOf(bad, 509))
  }
  @Test fun networkDecoderFormat() {
    assertEquals("network", PlayerErrors.kindOf(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, 0).kind)
    assertEquals("network", PlayerErrors.kindOf(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT, 0).kind)
    assertEquals("decoder", PlayerErrors.kindOf(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, 0).kind)
    assertEquals("format", PlayerErrors.kindOf(PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED, 0).kind)
    assertEquals("format", PlayerErrors.kindOf(PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED, 0).kind)
    assertEquals(PlayerError("other", 0), PlayerErrors.kindOf(PlaybackException.ERROR_CODE_IO_UNSPECIFIED, 0))
  }
  @Test fun noTextCanTravel() {
    // What JS gets is a kind and a status only: a text field (an exception message can hold the stream URL) fails this
    assertEquals(listOf("kind", "status"), PlayerError::class.java.declaredFields.map { it.name }.filter { !it.startsWith("$") }.sorted())
  }
}
