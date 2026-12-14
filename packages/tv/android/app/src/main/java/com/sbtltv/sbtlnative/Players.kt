package com.sbtltv.sbtlnative

import android.os.Handler
import android.os.Looper

interface PlayerHandle {
  /** seq: this open's number, carried by every event that follows it. */
  fun open(url: String, live: Boolean, startAtMs: Long, seq: Int, allowLan: Boolean)
  fun play()
  fun pause()
  fun seek(ms: Long)
  fun stop()
  fun selectTrack(type: String, index: Int)
  fun release()
}

// Every player in the process, by id (spec 2026-12-10: no global player; multiview later creates several). Media3 must
// be used on the main thread: calls are posted there (tests run them inline). Views look their player up here.
object Players {
  private val all = HashMap<Int, PlayerHandle>()
  private var next = 1
  /** Where events go (the UI runtime's module sets it). */
  @Volatile var sink: (Map<String, Any?>) -> Unit = {}
  internal var factory: (Int) -> PlayerHandle = { id -> Player(id) { e -> sink(e) } }
  internal var runOnMain: (() -> Unit) -> Unit = { f -> if (Looper.myLooper() == Looper.getMainLooper()) f() else Handler(Looper.getMainLooper()).post(f) }

  @Synchronized fun create(): Int { val id = next++; all[id] = factory(id); return id }
  @Synchronized fun handle(id: Int): PlayerHandle? = all[id]
  fun get(id: Int): Player? = handle(id) as? Player
  /** false when there is no such player (released). */
  fun call(id: Int, f: (PlayerHandle) -> Unit): Boolean { val h = handle(id) ?: return false; runOnMain { f(h) }; return true }
  fun release(id: Int) { val h = synchronized(this) { all.remove(id) } ?: return; runOnMain { h.release() } }
  fun releaseAll() { val ids = synchronized(this) { all.keys.toList() }; ids.forEach { release(it) } }
}
