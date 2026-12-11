package com.sbtltv.sbtlnative

import android.view.KeyEvent

// Remote keys for screens that own their focus (the library grid recycles its rows, so Android's focus search must
// not run there). Off by default: elsewhere Android's focus works as usual.
object KeyCapture {
  @Volatile var on = false
  fun nameOf(keyCode: Int): String? = when (keyCode) {
    KeyEvent.KEYCODE_DPAD_UP -> "up"
    KeyEvent.KEYCODE_DPAD_DOWN -> "down"
    KeyEvent.KEYCODE_DPAD_LEFT -> "left"
    KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> "ok"
    KeyEvent.KEYCODE_BACK -> "back"
    KeyEvent.KEYCODE_MENU -> "menu"
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "next"
    KeyEvent.KEYCODE_MEDIA_REWIND -> "prev"
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "playpause"
    KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
    KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
    else -> null
  }
}
