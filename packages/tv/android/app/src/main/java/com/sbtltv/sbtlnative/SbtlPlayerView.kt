package com.sbtltv.sbtlnative

import android.content.Context
import android.view.SurfaceView
import android.widget.FrameLayout
import androidx.media3.ui.SubtitleView

// The picture of one player: a SurfaceView (cheap path, 4K/HDR) with the caption layer above it. React Native views
// drawn over it are where overlay cost is measured (spec section 3). A view shows the player its playerId names; a
// change moves the picture without restarting either player.
class SbtlPlayerView(ctx: Context) : FrameLayout(ctx) {
  val surface = SurfaceView(ctx)
  private val captions = SubtitleView(ctx)
  private var playerId = 0
  init {
    addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    addView(captions, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun setPlayerId(id: Int) {
    if (id == playerId) return
    detach(); playerId = id
    Players.get(id)?.let { p -> p.attach(this); p.cues = { c -> captions.setCues(c.cues) } }
  }
  fun detach() {
    Players.get(playerId)?.let { p -> if (p.view === this) { p.detach(this); p.cues = {} } }
    captions.setCues(emptyList()); playerId = 0
  }
  override fun onDetachedFromWindow() { detach(); super.onDetachedFromWindow() }
}
