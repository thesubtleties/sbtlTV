package com.sbtltv.sbtlnative

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KeyCaptureTest {
  @Test fun `remote keys map to the names the library uses`() {
    val want = mapOf(
      KeyEvent.KEYCODE_DPAD_UP to "up", KeyEvent.KEYCODE_DPAD_DOWN to "down", KeyEvent.KEYCODE_DPAD_LEFT to "left",
      KeyEvent.KEYCODE_DPAD_RIGHT to "right", KeyEvent.KEYCODE_DPAD_CENTER to "ok", KeyEvent.KEYCODE_ENTER to "ok",
      KeyEvent.KEYCODE_BACK to "back", KeyEvent.KEYCODE_MENU to "menu",
      KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "next", KeyEvent.KEYCODE_MEDIA_REWIND to "prev",
    )
    for ((code, name) in want) assertEquals("$code", name, KeyCapture.nameOf(code))
  }
  @Test fun `the remote's media keys reach the player`() {
    assertEquals("playpause", KeyCapture.nameOf(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE))
    assertEquals("play", KeyCapture.nameOf(KeyEvent.KEYCODE_MEDIA_PLAY))
    assertEquals("pause", KeyCapture.nameOf(KeyEvent.KEYCODE_MEDIA_PAUSE))
  }
  @Test fun `other keys stay Android's`() {
    assertNull(KeyCapture.nameOf(KeyEvent.KEYCODE_HOME))
    assertNull(KeyCapture.nameOf(KeyEvent.KEYCODE_VOLUME_UP))
  }
}
