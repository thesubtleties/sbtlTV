package com.sbtltv.sbtlnative

import androidx.media3.common.PlaybackException
import androidx.media3.datasource.HttpDataSource

data class PlayerError(val kind: String, val status: Int)

// What JS hears about a playback failure: a kind and an HTTP status, never the exception's text (it can hold the
// stream URL, which carries the provider login).
object PlayerErrors {
  // Xtream panels answer these when the account is at its stream limit
  private val LIMIT = setOf(458, 509)
  fun kindOf(e: PlaybackException): PlayerError {
    var c: Throwable? = e.cause
    while (c != null) { if (c is HttpDataSource.InvalidResponseCodeException) return kindOf(e.errorCode, c.responseCode); c = c.cause }
    return kindOf(e.errorCode, 0)
  }
  /** status: the HTTP status when the failure was a bad one, else 0. */
  fun kindOf(errorCode: Int, status: Int): PlayerError {
    if (status > 0) return PlayerError(if (status in LIMIT) "limit" else "http", status)
    return when (errorCode) {
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_TIMEOUT -> PlayerError("network", 0)
      PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
      PlaybackException.ERROR_CODE_DECODING_FAILED -> PlayerError("decoder", 0)
      PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED, PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
      PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED, PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
      PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED, PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES -> PlayerError("format", 0)
      else -> PlayerError("other", 0)
    }
  }
}
