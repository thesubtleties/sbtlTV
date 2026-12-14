package com.sbtltv.tv
import android.content.res.Configuration
import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

import android.app.Application
import com.facebook.react.PackageList
import com.ammarahmed.reactnativeworkers.WorkerTurboModules
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
          add(com.sbtltv.sbtlnative.SbtlNativePackage())
          add(com.sbtltv.sbtlnative.SbtlPlayerPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // SQLite's temp files (sorts, index builds) go to the app cache, never RAM, before any database opens.
    android.system.Os.setenv("SQLITE_TMPDIR", cacheDir.absolutePath, true)
    loadReactNative(this)
    // Workers started with nativeModules: true get this app's packages (Android has no global registry): op-sqlite
    // installs its JSI bindings and SbtlNative resolves inside each worker runtime, nested ones included.
    reactHost.addReactInstanceEventListener(object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        val app = context as? ReactApplicationContext ?: return
        WorkerTurboModules.initialize(app, PackageList(this@MainApplication).packages.apply { add(com.sbtltv.sbtlnative.SbtlNativePackage()) })
      }
    })
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
