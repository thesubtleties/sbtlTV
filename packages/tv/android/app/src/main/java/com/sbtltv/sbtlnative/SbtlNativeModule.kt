package com.sbtltv.sbtlnative

import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.os.Debug
import android.os.StatFs
import android.util.Base64
import android.view.WindowManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.UUID
import java.util.concurrent.ExecutorService

// The TurboModule (spec: packages/tv/specs/NativeSbtlNative.ts). Thin: the logic lives in FileOps, TextReaders,
// Transfers and Utf8Decoder (JVM-tested). Slow calls run on Pools.net / Pools.io, never on React Native's serial module queue.
class SbtlNativeModule(private val ctx: ReactApplicationContext) : NativeSbtlNativeSpec(ctx) {
  override fun getName() = NAME
  private val life = Lifetime()

  // React Native calls this when the runtime that owns this instance is torn down (a worker terminated, a reload):
  // that runtime's downloads stop (partial files deleted) and its text readers close. Other runtimes are untouched.
  override fun invalidate() {
    life.cancel()
    // The UI runtime going away (a reload) takes its players with it; a worker's instance owns none
    if (Player.app === ctx) { Players.releaseAll(); Players.sink = {}; Player.app = null }
    try { ctx.applicationContext.unregisterComponentCallbacks(trimCallbacks) } catch (e: Exception) { /* never registered */ }
    super.invalidate()
  }

  // Android's low-memory signal, passed to this runtime as the onTrimMemory event (the UI forwards it to the data
  // worker). Registered per instance and removed when the runtime goes away.
  private val trimCallbacks = object : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) { if (TrimLevels.forward(level)) emitOnTrimMemory(level.toDouble()) }
    override fun onConfigurationChanged(newConfig: Configuration) {}
    @Deprecated("deprecated in API 34") override fun onLowMemory() {}
  }
  init { ctx.applicationContext.registerComponentCallbacks(trimCallbacks) }

  // Playback (spec 2026-12-10). Only the UI runtime creates players; its instance becomes their event sink then.
  private fun ownPlayback() {
    if (Player.app === ctx) return
    Player.app = ctx; Players.sink = { e -> emitOnPlayerEvent(Arguments.makeNativeMap(e)) }
    // Media3 logs playback errors with their cause (the provider's host, an HLS playlist line): off in release (review F12)
    androidx.media3.common.util.Log.setLogLevel(if (com.sbtltv.tv.BuildConfig.DEBUG) androidx.media3.common.util.Log.LOG_LEVEL_ALL else androidx.media3.common.util.Log.LOG_LEVEL_OFF)
  }
  override fun playerCreate(): Double { ownPlayback(); return Players.create().toDouble() }
  override fun playerRelease(id: Double): Boolean { Players.release(id.toInt()); return true }
  override fun playerOpen(id: Double, url: String, live: Boolean, startAtMs: Double, seq: Double, allowLan: Boolean): Boolean = Players.call(id.toInt()) { it.open(url, live, startAtMs.toLong(), seq.toInt(), allowLan) }
  override fun playerPlay(id: Double) = Players.call(id.toInt()) { it.play() }
  override fun playerPause(id: Double) = Players.call(id.toInt()) { it.pause() }
  override fun playerSeek(id: Double, ms: Double) = Players.call(id.toInt()) { it.seek(ms.toLong()) }
  override fun playerStop(id: Double) = Players.call(id.toInt()) { it.stop() }
  override fun playerSelectTrack(id: Double, type: String, index: Double) = Players.call(id.toInt()) { it.selectTrack(type, index.toInt()) }

  override fun dirs(): WritableMap = Arguments.createMap().apply {
    putString("document", ctx.filesDir.absolutePath); putString("cache", ctx.cacheDir.absolutePath)
  }
  override fun exists(path: String) = FileOps.exists(path)
  override fun list(dir: String): WritableArray = Arguments.createArray().apply { FileOps.list(dir).forEach { pushString(it) } }
  override fun size(path: String) = FileOps.size(path).toDouble()
  // Boolean, not Unit: a void TurboModule method would run asynchronously (see the spec).
  override fun remove(path: String): Boolean { FileOps.remove(path); return true }
  override fun mkdirs(path: String): Boolean { FileOps.mkdirs(path); return true }
  override fun writeText(path: String, text: String): Boolean { FileOps.writeText(path, text); return true }
  override fun readHead(path: String, bytes: Double): String = Base64.encodeToString(FileOps.readHead(path, bytes.toInt()), Base64.NO_WRAP)
  override fun uuid(): String = UUID.randomUUID().toString()
  // The same reading as the sampler (smaps_rollup, Pss + SwapPss), so a single read and a stage peak compare.
  // Debug.getMemoryInfo (whose total also counts swapped-out pages) only where the rollup is missing (before 4.14).
  override fun memoryInfo(): WritableMap {
    val r = MemorySampler.readProcSelf() ?: Debug.MemoryInfo().let { mi ->
      Debug.getMemoryInfo(mi)
      val rssKb = File("/proc/self/status").readLines().firstOrNull { it.startsWith("VmRSS:") }?.filter { it.isDigit() }?.toLongOrNull() ?: -1
      MemorySampler.Reading(mi.totalPss.toLong(), rssKb)
    }
    return Arguments.createMap().apply {
      putDouble("pssKb", r.totalPssKb.toDouble()); putDouble("rssKb", r.rssKb.toDouble())
      putDouble("freeDiskBytes", StatFs(ctx.filesDir.path).availableBytes.toDouble())
    }
  }

  // Keeps the screen (and Fire OS's screensaver) off while on; the UI runtime only (workers have no activity: false).
  override fun keepScreenOn(on: Boolean): Boolean {
    val a = ctx.currentActivity ?: return false
    a.runOnUiThread { if (on) a.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else a.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    return true
  }

  // Remote keys to JS ('tvkey' events from MainActivity) instead of Android's focus, for screens that own their focus.
  override fun captureKeys(on: Boolean): Boolean { KeyCapture.on = on; return true }

  override fun memoryStageBegin(stage: String): Boolean { MemorySampler.process.begin(stage); return true }
  override fun memoryStageEnd(): WritableMap = MemorySampler.process.end().let { r ->
    Arguments.createMap().apply {
      putString("stage", r.stage); putDouble("peakPssKb", r.peakPssKb.toDouble()); putDouble("peakRamPssKb", r.peakRamPssKb.toDouble())
      putDouble("peakSwapPssKb", r.peakSwapPssKb.toDouble()); putDouble("peakRssKb", r.peakRssKb.toDouble())
      putDouble("lastPssKb", r.lastPssKb.toDouble()); putDouble("samples", r.samples.toDouble()); putDouble("maxReadUs", r.maxReadUs.toDouble())
    }
  }

  override fun removeAsync(path: String, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") { FileOps.removeStrict(path); null }
  override fun rename(from: String, to: String, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") { Transfers.renameFile(from, to); null }
  override fun openText(path: String, chunkBytes: Double, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") { TextReaders.open(path, chunkBytes.toInt(), life).toDouble() }
  override fun readText(id: Double, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") {
    val t = TextReaders.read(id.toInt())
    Arguments.createMap().apply { putString("text", t ?: ""); putBoolean("done", t == null) }
  }
  override fun closeText(id: Double, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") { TextReaders.close(id.toInt(), life); null }
  override fun fetchToFile(url: String, dest: String, maxBytes: Double, decoded: Boolean, promise: Promise) = slow(Pools.net, promise, "ERR_NETWORK") {
    val r = Transfers.fetchToFile(url, dest, maxBytes.toLong(), decoded, life)
    Arguments.createMap().apply { putInt("status", r.status); putString("statusText", r.statusText); putString("location", r.location ?: ""); putDouble("bytes", r.bytes.toDouble()) }
  }
  override fun fetchText(url: String, maxBytes: Double, promise: Promise) = slow(Pools.net, promise, "ERR_NETWORK") {
    val r = Transfers.fetchText(url, maxBytes.toLong(), life)
    Arguments.createMap().apply { putInt("status", r.status); putString("statusText", r.statusText); putString("location", r.location ?: ""); putString("text", r.text) }
  }
  override fun gunzipFile(src: String, dest: String, maxBytes: Double, promise: Promise) = slow(Pools.io, promise, "ERR_GZIP") { Transfers.gunzipFile(src, dest, maxBytes.toLong(), life); null }
  override fun sha256File(path: String, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") { Transfers.sha256File(path, life) }

  // Setup and relay (spec 2026-12-06): random bytes for the relay crypto, the proof-of-work, a received setup's gzip,
  // and the Keystore box for the TV's secrets.
  private val random = SecureRandom()
  private val powCancelled = ConcurrentHashMap.newKeySet<Int>()
  override fun randomBytes(n: Double): String = ByteArray(n.toInt()).also { random.nextBytes(it) }.let { Base64.encodeToString(it, Base64.NO_WRAP) }
  override fun cancelPow(id: Double): Boolean { powCancelled.add(id.toInt()); return true }
  override fun solvePow(input: String, bits: Double, start: Double, id: Double, promise: Promise) = slow(Pools.work, promise, "ERR_POW") {
    try { Pow.solveParallel(input, bits.toInt(), start.toLong(), Pools.POW_THREADS, Pools.powSearch) { powCancelled.contains(id.toInt()) || life.cancelled } } finally { powCancelled.remove(id.toInt()) }
  }
  override fun sealSecret(text: String, promise: Promise) = slow(Pools.io, promise, "ERR_SECRET") { Base64.encodeToString(SecretBox.seal(Vault.key(), text.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP) }
  // ERR_SECRET_LOST only when the box can never open (no key, tag mismatch, key invalidated, damaged data): the store
  // then resets. Any other failure (the keystore not ready at boot) is ERR_SECRET and the store tries again later.
  override fun openSecret(sealed: String, promise: Promise) = Pools.io.execute {
    try {
      life.check()
      val key = Vault.existingKey()
      if (key == null) promise.reject("ERR_SECRET_LOST", "no key")
      else promise.resolve(String(SecretBox.open(key, Base64.decode(sealed, Base64.NO_WRAP)), Charsets.UTF_8))
    } catch (e: Throwable) { promise.reject(if (Vault.provesLoss(e)) "ERR_SECRET_LOST" else "ERR_SECRET", e.message ?: e.javaClass.simpleName, e) }
  }
  // The drop as the relay sent it (base64, decoded strictly: it must re-encode to the same text, as decodeB64 checks).
  override fun openDrop(sealedB64: String, keyB64: String, aadB64: String, maxBytes: Double, promise: Promise) = slow(Pools.io, promise, "ERR_DROP") {
    val sealed = Base64.decode(sealedB64, Base64.NO_WRAP)
    require(Base64.encodeToString(sealed, Base64.NO_WRAP) == sealedB64) { "bad base64" }
    Drop.open(sealed, Base64.decode(keyB64, Base64.NO_WRAP), Base64.decode(aadB64, Base64.NO_WRAP), maxBytes.toInt())
  }
  override fun sealSecretSync(text: String): String = Base64.encodeToString(SecretBox.seal(Vault.key(), text.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
  // JS sees these as "Exception in HostFunction: ..." without a code; Sync treats any failure as "keyring" (owner: the
  // person chooses Leave), so the two names are for logs and the debug screen only.
  override fun openSecretSync(sealed: String): String {
    try {
      val key = Vault.existingKey() ?: throw IllegalStateException("ERR_SECRET_LOST no key")
      return String(SecretBox.open(key, Base64.decode(sealed, Base64.NO_WRAP)), Charsets.UTF_8)
    } catch (e: IllegalStateException) { throw e }
    catch (e: Throwable) { throw IllegalStateException(if (Vault.provesLoss(e)) "ERR_SECRET_LOST" else "ERR_SECRET", e) }
  }
  override fun gzipSync(dataB64: String): String = Base64.encodeToString(Gzip.gzip(Base64.decode(dataB64, Base64.NO_WRAP)), Base64.NO_WRAP)
  override fun gunzipSync(dataB64: String, maxBytes: Double): String =
    try { Base64.encodeToString(Gzip.gunzip(Base64.decode(dataB64, Base64.NO_WRAP), maxBytes.toInt()), Base64.NO_WRAP) }
    catch (e: IllegalStateException) { throw IllegalStateException("ERR_GZIP ${e.message}", e) }
  override fun openBoxSync(sealedB64: String, keyB64: String, aadB64: String, maxBytes: Double): String {
    val sealed = Base64.decode(sealedB64, Base64.NO_WRAP)
    require(Base64.encodeToString(sealed, Base64.NO_WRAP) == sealedB64) { "bad base64" }
    return SyncBox.open(sealed, Base64.decode(keyB64, Base64.NO_WRAP), Base64.decode(aadB64, Base64.NO_WRAP), maxBytes.toInt())
  }
  override fun sealBoxSync(plain: String, keyB64: String, aadB64: String): String =
    Base64.encodeToString(SyncBox.seal(plain, Base64.decode(keyB64, Base64.NO_WRAP), Base64.decode(aadB64, Base64.NO_WRAP), random), Base64.NO_WRAP)
  override fun relayRequest(method: String, url: String, headersJson: String, body: String, maxBytes: Double, origin: String, promise: Promise) = slow(Pools.net, promise, "ERR_NETWORK") {
    val h = org.json.JSONObject(headersJson).let { j -> j.keys().asSequence().associateWith { j.getString(it) } }
    val r = Relay.request(method, url, h, body.ifEmpty { null }, maxBytes.toLong(), origin, life)
    Arguments.createMap().apply { putInt("status", r.status); putString("headersJson", org.json.JSONObject(r.headers).toString()); putString("text", r.text) }
  }
  override fun writeAtomic(path: String, text: String, promise: Promise) = slow(Pools.io, promise, "ERR_FILE") { FileOps.writeAtomic(path, text); null }
  override fun resetSecretKey(promise: Promise) = slow(Pools.io, promise, "ERR_SECRET") { Vault.reset(); null }

  // Runs on one of the module's pools (net for network waits, io for file work); the size cap keeps its own code everywhere (TS adapters turn it into today's text).
  private fun slow(pool: ExecutorService, promise: Promise, code: String, work: () -> Any?) {
    pool.execute {
      // A call queued before its runtime went away doesn't run (rename, removeAsync, openText have no loop to check).
      try { life.check(); promise.resolve(work()) }
      catch (e: SizeCapException) { promise.reject("ERR_SIZE_CAP", "size cap exceeded") }
      // Throwable, not Exception: an OutOfMemoryError on a pool thread would otherwise kill the app with the promise unsettled.
      catch (e: Throwable) { promise.reject(code, e.message ?: e.javaClass.simpleName, e) }
    }
  }

  companion object { const val NAME = "SbtlNative" }
}
