package com.sbtltv.sbtlnative

import okhttp3.Call
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

class CancelledException : IOException("cancelled")

// One per module instance = one per JS runtime (UI, data worker, sync worker). When that runtime goes away
// (worker terminated, reload), invalidate() cancels it: in-flight requests close their connection (the transfer's
// own catch deletes its partial file), loops stop at their next chunk, open text readers close.
open class Lifetime {
  @Volatile var cancelled = false
    private set
  private val calls: MutableSet<Call> = ConcurrentHashMap.newKeySet()
  private val readers: MutableSet<Int> = ConcurrentHashMap.newKeySet()

  fun check() { if (cancelled) throw CancelledException() }

  // Added before the flag is read: a cancel() racing this call either sees the call or the call sees the flag.
  fun <T> track(call: Call, body: () -> T): T {
    calls.add(call)
    try { if (cancelled) { call.cancel(); throw CancelledException() }; return body() }
    finally { calls.remove(call) }
  }

  fun ownReader(id: Int) { readers.add(id); if (cancelled) { TextReaders.close(id); readers.remove(id) } }
  fun releaseReader(id: Int) { readers.remove(id) }

  open fun cancel() {
    cancelled = true
    calls.forEach { it.cancel() }
    readers.toList().forEach { TextReaders.close(it); readers.remove(it) }
  }

  // Callers with no runtime (JVM tests, defaults): shared by all of them, so it can never be cancelled.
  companion object { val NONE: Lifetime = object : Lifetime() { override fun cancel() {} } }
}
