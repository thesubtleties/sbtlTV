package com.sbtltv.sbtlnative

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlayersTest {
  private class Fake : PlayerHandle {
    val calls = mutableListOf<String>()
    override fun open(url: String, live: Boolean, startAtMs: Long, seq: Int, allowLan: Boolean) { calls += "open $live $startAtMs $seq" }
    override fun play() { calls += "play" }
    override fun pause() { calls += "pause" }
    override fun seek(ms: Long) { calls += "seek $ms" }
    override fun stop() { calls += "stop" }
    override fun selectTrack(type: String, index: Int) { calls += "track $type $index" }
    override fun release() { calls += "release" }
  }
  private val made = mutableMapOf<Int, Fake>()
  init { Players.runOnMain = { it() }; Players.factory = { id -> Fake().also { made[id] = it } } }
  @After fun reset() { Players.releaseAll() }

  @Test fun idsAreDistinctAndCallsReachTheirOwnPlayer() {
    val a = Players.create(); val b = Players.create()
    assertNotEquals(a, b)
    Players.call(a) { it.play() }; Players.call(b) { it.pause() }
    assertEquals(listOf("play"), made[a]!!.calls); assertEquals(listOf("pause"), made[b]!!.calls)
  }
  @Test fun releaseStopsTheCallsAndIsSafeTwice() {
    val a = Players.create()
    Players.release(a); Players.release(a)
    assertEquals(listOf("release"), made[a]!!.calls)
    assertFalse(Players.call(a) { it.play() })
    assertNull(Players.handle(a))
  }
}
