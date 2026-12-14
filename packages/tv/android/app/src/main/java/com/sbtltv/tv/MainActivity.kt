package com.sbtltv.tv
import expo.modules.ReactActivityDelegateWrapper

import android.view.KeyEvent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.sbtltv.sbtlnative.KeyCapture
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      ReactActivityDelegateWrapper(this, BuildConfig.IS_NEW_ARCHITECTURE_ENABLED, DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled))

  // The activity really leaving the screen (Home, another app, sleep), not just paused under an overlay (Alexa, quick
  // settings, the input picker), which React Native's AppState also reports as 'background'. The player saves, stops
  // and frees its decoder only on this (review F3, owner 2026-12-11).
  override fun onStop() {
    super.onStop()
    (application as ReactApplication).reactHost?.currentReactContext?.emitDeviceEvent("tvhost", Arguments.createMap().apply { putString("state", "stop") })
  }

  // While a screen captures keys (KeyCapture.on), its remote presses go to JS (auto-repeat and press time included)
  // and Android's focus search never runs; otherwise everything is Android's as usual.
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (!KeyCapture.on) return super.dispatchKeyEvent(event)
    val name = KeyCapture.nameOf(event.keyCode) ?: return super.dispatchKeyEvent(event)
    if (event.action == KeyEvent.ACTION_DOWN) {
      val map = Arguments.createMap()
      map.putString("key", name)
      map.putInt("repeat", event.repeatCount)
      map.putDouble("at", event.eventTime.toDouble())
      map.putDouble("now", android.os.SystemClock.uptimeMillis().toDouble())
      (application as ReactApplication).reactHost?.currentReactContext?.emitDeviceEvent("tvkey", map)
    }
    return true
  }
}
