package com.sbtltv.sbtlnative

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.text.CueGroup
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import com.facebook.react.bridge.ReactApplicationContext
import org.json.JSONArray
import org.json.JSONObject
import androidx.media3.common.Player as M3

// One Media3 player (main thread only). Buffers sized for the stick (1.7 GB): live keeps little, VOD more (tuned from
// stick numbers). Live 608 captions come from TS streams (caption channel 1 declared). The URL lives only in the
// MediaItem between open and stop. Events never carry an exception's text (PlayerErrors).
class Player(private val id: Int, private val emit: (Map<String, Any?>) -> Unit) : PlayerHandle {
  companion object { @Volatile var app: ReactApplicationContext? = null }
  private val main = Handler(Looper.getMainLooper())
  private var exo: ExoPlayer? = null
  private var builtLive: Boolean? = null
  private var openedAt = 0L
  private var seq = 0   // the current open's number (JS drops events of earlier opens)
  var view: SbtlPlayerView? = null; private set
  var cues: (CueGroup) -> Unit = {}

  private fun build(live: Boolean): ExoPlayer {
    val ctx = app ?: error("no app context")
    // Live: providers deliver in bursts (5 s slices from 0.7 to 12 Mbit/s on one channel, 2026-12-10): start after 2 s,
    // resume after 4 s and keep up to 30 s, or a burst gap stalls the picture.
    val load = if (live) DefaultLoadControl.Builder().setBufferDurationsMs(8_000, 30_000, 2_000, 4_000).build()
               else DefaultLoadControl.Builder().setBufferDurationsMs(10_000, 40_000, 1_500, 3_000).build()
    val extractors = DefaultExtractorsFactory().setTsSubtitleFormats(listOf(
      Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_CEA608).setAccessibilityChannel(1).build()))
    return ExoPlayer.Builder(ctx).setLoadControl(load)
      .setMediaSourceFactory(DefaultMediaSourceFactory(PlayerHttp.dataSourceFactory(), extractors)).build().also { p ->
        p.addListener(object : M3.Listener {
          override fun onPlaybackStateChanged(s: Int) = state()
          override fun onIsPlayingChanged(playing: Boolean) { state(); if (playing) { main.removeCallbacks(ticker); tick() } }
          override fun onRenderedFirstFrame() = send("firstFrame", mapOf("atMs" to (SystemClock.elapsedRealtime() - openedAt).toDouble()))
          override fun onTracksChanged(t: Tracks) = send("tracks", mapOf("tracks" to tracksJson(t)))
          override fun onCues(c: CueGroup) = cues(c)
          override fun onPlayerError(e: PlaybackException) { val r = PlayerErrors.kindOf(e); send("error", mapOf("error" to r.kind, "status" to r.status.toDouble())) }
        })
      }
  }

  override fun open(url: String, live: Boolean, startAtMs: Long, seq: Int) {
    // An open queued before the UI runtime went away (a reload) has no context to build with: nothing to play for
    if (app == null && (exo == null || builtLive != live)) return
    stop()
    this.seq = seq
    // Live and VOD buffer differently: a switch between them builds a new ExoPlayer
    if (builtLive != live) { exo?.release(); exo = null }
    val p = exo ?: build(live).also { exo = it; builtLive = live }
    view?.let { p.setVideoSurfaceView(it.surface) }
    openedAt = SystemClock.elapsedRealtime()
    p.setMediaItem(MediaItem.fromUri(url), if (startAtMs > 0) startAtMs else C.TIME_UNSET)
    p.prepare(); p.playWhenReady = true
  }
  override fun play() { exo?.play() }
  override fun pause() { exo?.pause() }
  override fun seek(ms: Long) { exo?.seekTo(ms) }
  // Drops the media item (and its URL) and frees the decoders; the ExoPlayer stays for the next open.
  override fun stop() { main.removeCallbacks(ticker); exo?.let { it.stop(); it.clearMediaItems() } }
  override fun selectTrack(type: String, index: Int) {
    val p = exo ?: return
    val t = if (type == "audio") C.TRACK_TYPE_AUDIO else C.TRACK_TYPE_TEXT
    if (index < 0) { p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setTrackTypeDisabled(t, true).build(); return }
    val g = p.currentTracks.groups.filter { it.type == t }.getOrNull(index) ?: return
    p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setTrackTypeDisabled(t, false)
      .setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, 0)).build()
  }
  override fun release() { main.removeCallbacksAndMessages(null); view?.detach(); exo?.release(); exo = null; builtLive = null }

  /** The view this player draws to; a new one takes it over without a restart (multiview tile -> full screen). */
  fun attach(v: SbtlPlayerView) { if (view !== v) view?.detach(); view = v; exo?.setVideoSurfaceView(v.surface) }
  fun detach(v: SbtlPlayerView) { if (view === v) { exo?.clearVideoSurfaceView(v.surface); view = null } }

  private fun state() {
    val p = exo ?: return
    val s = when {
      p.playerError != null -> "error"; p.playbackState == M3.STATE_ENDED -> "ended"; p.playbackState == M3.STATE_BUFFERING -> "buffering"
      p.playbackState == M3.STATE_IDLE -> "idle"; p.isPlaying -> "playing"; else -> "paused"
    }
    send("state", mapOf("state" to s))
  }
  private val ticker = Runnable { tick() }
  // Position about once a second while playing, with the debug stats (no URL in them)
  private fun tick() {
    val p = exo ?: return
    send("time", mapOf("posMs" to p.currentPosition.toDouble(), "durMs" to (if (p.duration == C.TIME_UNSET) -1.0 else p.duration.toDouble())))
    val f = p.videoFormat; val c = p.videoDecoderCounters
    send("stats", mapOf("stats" to JSONObject().put("w", f?.width ?: 0).put("h", f?.height ?: 0).put("codec", f?.codecs ?: f?.sampleMimeType ?: "")
      .put("dropped", c?.droppedBufferCount ?: 0).put("bufferMs", p.totalBufferedDuration).toString()))
    if (p.isPlaying) main.postDelayed(ticker, 1000)
  }
  private fun tracksJson(t: Tracks): String {
    val out = JSONArray()
    for (type in listOf(C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_TEXT)) t.groups.filter { it.type == type }.forEachIndexed { i, g ->
      val f = g.getTrackFormat(0)
      out.put(JSONObject().put("type", if (type == C.TRACK_TYPE_AUDIO) "audio" else "text").put("index", i)
        .put("lang", f.language ?: "").put("label", f.label ?: "").put("selected", g.isSelected)
        .put("mime", f.sampleMimeType ?: "").put("supported", g.isSupported))
    }
    return out.toString()
  }
  private fun send(kind: String, extra: Map<String, Any?>) {
    emit(mapOf("id" to id.toDouble(), "seq" to seq.toDouble(), "kind" to kind, "state" to "", "posMs" to -1.0, "durMs" to -1.0, "error" to "", "status" to 0.0,
      "tracks" to "", "stats" to "", "atMs" to -1.0) + extra)
  }
}
