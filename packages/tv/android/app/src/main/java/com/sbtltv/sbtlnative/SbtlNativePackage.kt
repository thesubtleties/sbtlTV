package com.sbtltv.sbtlnative

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

// A BaseReactPackage (lazy, new architecture): react-native-workers resolves these for worker runtimes (PR C).
class SbtlNativePackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == SbtlNativeModule.NAME) SbtlNativeModule(reactContext) else null
  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(SbtlNativeModule.NAME to ReactModuleInfo(SbtlNativeModule.NAME, SbtlNativeModule::class.java.name, false, false, false, true))
  }
}
