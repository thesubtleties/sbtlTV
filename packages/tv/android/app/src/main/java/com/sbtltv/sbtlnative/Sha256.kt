package com.sbtltv.sbtlnative

// SHA-256 (FIPS 180-4) in plain Kotlin, for the proof-of-work only: Android's MessageDigest goes through a native call
// per hash, which costs more than the hash itself for these short inputs. The input's fixed prefix is hashed once
// (Prefix) and every nonce only finishes the last block or two. Checked against MessageDigest in Sha256Test.
object Sha256 {
  private val K = intArrayOf(
    0x428a2f98, 0x71374491, -0x4a3f0431, -0x164a245b, 0x3956c25b, 0x59f111f1, -0x6dc07d5c, -0x54e3a12b,
    -0x27f85568, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, -0x7f214e02, -0x6423f959, -0x3e640e8c,
    -0x1b64963f, -0x1041b87a, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    -0x67c1aeae, -0x57ce3993, -0x4ffcd838, -0x40a68039, -0x391ff40d, -0x2a586eb9, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, -0x7e3d36d2, -0x6d8dd37b,
    -0x5d40175f, -0x57e599b5, -0x3db47490, -0x3893ae5d, -0x2e6d17e7, -0x2966f9dc, -0xbf1ca7b, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, -0x7b3787ec, -0x7338fdf8, -0x6f410006, -0x5baf9315, -0x41065c09, -0x398e870e,
  )
  private val INIT = intArrayOf(0x6a09e667, -0x4498517b, 0x3c6ef372, -0x5ab00ac6, 0x510e527f, -0x64fa9774, 0x1f83d9ab, 0x5be0cd19)

  /** One 64-byte block of `b` at `off` into state `h`, using `w` (64 ints) as scratch. */
  fun compress(h: IntArray, b: ByteArray, off: Int, w: IntArray) {
    for (t in 0 until 16) {
      val i = off + t * 4
      w[t] = (b[i].toInt() and 0xff shl 24) or (b[i + 1].toInt() and 0xff shl 16) or (b[i + 2].toInt() and 0xff shl 8) or (b[i + 3].toInt() and 0xff)
    }
    for (t in 16 until 64) {
      val x = w[t - 15]; val y = w[t - 2]
      val s0 = Integer.rotateRight(x, 7) xor Integer.rotateRight(x, 18) xor (x ushr 3)
      val s1 = Integer.rotateRight(y, 17) xor Integer.rotateRight(y, 19) xor (y ushr 10)
      w[t] = w[t - 16] + s0 + w[t - 7] + s1
    }
    var a = h[0]; var bb = h[1]; var c = h[2]; var d = h[3]; var e = h[4]; var f = h[5]; var g = h[6]; var hh = h[7]
    for (t in 0 until 64) {
      val t1 = hh + (Integer.rotateRight(e, 6) xor Integer.rotateRight(e, 11) xor Integer.rotateRight(e, 25)) + ((e and f) xor (e.inv() and g)) + K[t] + w[t]
      val t2 = (Integer.rotateRight(a, 2) xor Integer.rotateRight(a, 13) xor Integer.rotateRight(a, 22)) + ((a and bb) xor (a and c) xor (bb and c))
      hh = g; g = f; f = e; e = d + t1; d = c; c = bb; bb = a; a = t1 + t2
    }
    h[0] += a; h[1] += bb; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh
  }

  fun digest(input: ByteArray): ByteArray = ByteArray(32).also { Prefix(ByteArray(0)).finish(input, 0, input.size, it) }

  /** The state after a fixed prefix's whole blocks; finish() adds a suffix and pads. Not thread-safe: one per thread. */
  class Prefix(prefix: ByteArray) {
    private val state = INIT.copyOf()
    private val rest: ByteArray            // the prefix bytes after its last whole block
    private val prefixLen = prefix.size.toLong()
    private val h = IntArray(8)
    private val w = IntArray(64)
    private var tail = ByteArray(256)

    init {
      val whole = prefix.size / 64 * 64
      for (off in 0 until whole step 64) compress(state, prefix, off, w)
      rest = prefix.copyOfRange(whole, prefix.size)
    }

    /** SHA-256(prefix ‖ suffix[off until off+len]) into out (32 bytes). */
    fun finish(suffix: ByteArray, off: Int, len: Int, out: ByteArray) {
      if (rest.size + len + 128 > tail.size) tail = ByteArray(rest.size + len + 128)   // only for long one-off inputs
      state.copyInto(h)
      var n = rest.size
      rest.copyInto(tail)
      System.arraycopy(suffix, off, tail, n, len); n += len
      // Whole blocks of the suffix beyond the first: compress them as they come
      var at = 0
      while (n - at >= 64) { compress(h, tail, at, w); at += 64 }
      val left = n - at
      val pad = if (left < 56) 64 else 128
      val end = at + pad
      tail.fill(0, at + left, end)
      tail[at + left] = 0x80.toByte()
      val bits = (prefixLen + len) * 8
      for (i in 0 until 8) tail[end - 1 - i] = (bits ushr (8 * i)).toByte()
      var p = at
      while (p < end) { compress(h, tail, p, w); p += 64 }
      for (i in 0 until 8) { val v = h[i]; out[i * 4] = (v ushr 24).toByte(); out[i * 4 + 1] = (v ushr 16).toByte(); out[i * 4 + 2] = (v ushr 8).toByte(); out[i * 4 + 3] = v.toByte() }
    }
  }
}
