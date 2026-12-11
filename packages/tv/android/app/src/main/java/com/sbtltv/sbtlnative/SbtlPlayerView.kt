package com.sbtltv.sbtlnative

import android.content.Context
import android.view.SurfaceView
import android.widget.FrameLayout

// Stub until the view component lands (next commit).
class SbtlPlayerView(ctx: Context) : FrameLayout(ctx) {
  val surface = SurfaceView(ctx).also { addView(it) }
  fun detach() {}
}
