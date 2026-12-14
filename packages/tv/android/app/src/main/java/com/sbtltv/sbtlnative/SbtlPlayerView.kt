package com.sbtltv.sbtlnative

import android.content.Context
import android.view.Gravity
import android.view.SurfaceView
import android.widget.FrameLayout
import androidx.media3.common.VideoSize
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.SubtitleView

// The picture of one player: a SurfaceView (cheap path, 4K/HDR) with the caption layer above it. React Native views
// drawn over it are where overlay cost is measured (spec section 3). A view shows the player its playerId names; a
// change moves the picture without restarting either player.
class SbtlPlayerView(ctx: Context) : FrameLayout(ctx) {
  val surface = SurfaceView(ctx)
  // The picture keeps its shape (2.39:1 films, 4:3 SD channels): letterboxed in the view, never stretched (review F1)
  private val frame = AspectRatioFrameLayout(ctx).apply { resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT }
  private val captions = SubtitleView(ctx)
  private var wanted = 0     // the playerId prop: kept while the view is off-window (re-shown when it comes back)
  private var shown = 0      // the player attached right now
  init {
    frame.addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    addView(frame, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER))
    addView(captions, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun setPlayerId(id: Int) { wanted = id; show(id) }
  private fun show(id: Int) {
    if (id == shown) return
    detach(); shown = id
    Players.get(id)?.let { p -> p.attach(this); p.cues = { c -> captions.setCues(c.cues) } }
  }
  /** Lets go of the player shown (it keeps playing; another view may take it). The wanted id stays. */
  fun detach() {
    Players.get(shown)?.let { p -> if (p.view === this) { p.detach(this); p.cues = {} } }
    captions.setCues(emptyList()); shown = 0
  }
  fun setVideoSize(v: VideoSize) {
    if (v.width > 0 && v.height > 0) frame.setAspectRatio(v.width * v.pixelWidthHeightRatio / v.height)
  }
  // React Native (Fabric) lays out only what it knows about: a native child that changes size (the aspect frame) must
  // be measured and laid out here, or the new ratio never shows
  private val relayout = Runnable {
    measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    layout(left, top, right, bottom)
  }
  override fun requestLayout() { super.requestLayout(); post(relayout) }
  /** The view is gone for good. */
  fun drop() { detach(); wanted = 0 }
  // Android may take a view off the window and put it back (a move to another parent): the picture comes back with it
  override fun onAttachedToWindow() { super.onAttachedToWindow(); show(wanted) }
  override fun onDetachedFromWindow() { detach(); super.onDetachedFromWindow() }
}
