package com.sbtltv.sbtlnative

import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManagerDelegate
import com.facebook.react.viewmanagers.SbtlPlayerViewManagerDelegate
import com.facebook.react.viewmanagers.SbtlPlayerViewManagerInterface

@ReactModule(name = SbtlPlayerViewManager.NAME)
class SbtlPlayerViewManager : SimpleViewManager<SbtlPlayerView>(), SbtlPlayerViewManagerInterface<SbtlPlayerView> {
  private val delegate = SbtlPlayerViewManagerDelegate(this)
  override fun getDelegate(): ViewManagerDelegate<SbtlPlayerView> = delegate
  override fun getName() = NAME
  override fun createViewInstance(c: ThemedReactContext) = SbtlPlayerView(c)
  override fun setPlayerId(view: SbtlPlayerView, value: Int) = view.setPlayerId(value)
  override fun onDropViewInstance(view: SbtlPlayerView) { view.detach(); super.onDropViewInstance(view) }
  companion object { const val NAME = "SbtlPlayerView" }
}
