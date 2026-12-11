package com.sbtltv.sbtlnative

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

// The player view, for the UI runtime only (workers get SbtlNativePackage, not this).
class SbtlPlayerPackage : ReactPackage {
  override fun createNativeModules(c: ReactApplicationContext): List<NativeModule> = emptyList()
  override fun createViewManagers(c: ReactApplicationContext): List<ViewManager<*, *>> = listOf(SbtlPlayerViewManager())
}
