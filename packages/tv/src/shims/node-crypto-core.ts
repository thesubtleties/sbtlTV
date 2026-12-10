// The part of node:crypto the relay protocol uses (packages/mailbox/src/protocol: pairing, pow, code, sync), on noble. Metro
// resolves `node:crypto` to node-crypto.ts (this, with native random bytes); nothing else imports it. Parity with
// Node is node-crypto.shimtest.ts.
import { Buffer } from 'buffer';
import { x25519 } from '@noble/curves/ed25519.js';
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
type Bytes = Uint8Array;
const bytes = (d: string | Bytes): Bytes => (typeof d === 'string' ? Buffer.from(d, 'utf8') : d);

/** An X25519 key as the protocol uses Node's KeyObject: raw bytes, exported as DER. */
class Key {
  constructor(readonly kind: 'private' | 'public', readonly raw: Bytes) {}
  export(o: { format: string; type: string }): Buffer {
    if (o.format === 'der' && this.kind === 'public' && o.type === 'spki') return Buffer.concat([SPKI, Buffer.from(this.raw)]);
    if (o.format === 'der' && this.kind === 'private' && o.type === 'pkcs8') return Buffer.concat([PKCS8, Buffer.from(this.raw)]);
    throw new Error('unsupported key export');
  }
}
function fromDer(o: unknown, prefix: Buffer): Bytes {
  const key = (o as { key?: unknown }).key;
  if (!(key instanceof Uint8Array)) throw new Error('unsupported key input');
  const b = Buffer.from(key);
  // Buffer.compare, not subarray().equals: under Hermes subarray gives a plain Uint8Array (no typed-array species)
  if (b.length !== prefix.length + 32 || Buffer.compare(b.subarray(0, prefix.length), prefix) !== 0) throw new Error('bad key');
  return b.subarray(prefix.length);
}

/** AES-256-GCM in Node's cipher shape; the protocol always concatenates update() + final(), so it seals at final(). */
function aead(mode: 'enc' | 'dec', key: Bytes, iv: Bytes) {
  if (key.length !== 32) throw new RangeError('Invalid key length');   // aes-256 only, as Node
  const parts: Bytes[] = [];
  let aad: Bytes = new Uint8Array(0);
  let tag: Bytes | null = null;
  return {
    setAAD(a: Bytes) { aad = a; return this; },
    setAuthTag(t: Bytes) { tag = t; return this; },
    update(d: Bytes) { parts.push(d); return Buffer.alloc(0); },
    final(): Buffer {
      const data = Buffer.concat(parts.map((p) => Buffer.from(p)));
      if (mode === 'enc') {
        const out = gcm(key, iv, aad).encrypt(data);
        tag = out.subarray(out.length - 16);
        return Buffer.from(out.subarray(0, out.length - 16));
      }
      if (!tag) throw new Error('no auth tag');
      return Buffer.from(gcm(key, iv, aad).decrypt(Buffer.concat([data, Buffer.from(tag)])));
    },
    getAuthTag(): Buffer { if (!tag) throw new Error('not sealed yet'); return Buffer.from(tag); },
  };
}

export function makeNodeCrypto(random: (n: number) => Uint8Array) {
  const randomBytes = (n: number) => Buffer.from(random(n));
  return {
    randomBytes,
    /** A start point for a search, not a secret (pow.ts); a tiny modulo bias is fine. */
    randomInt(min: number, max: number) { return min + (randomBytes(6).readUIntBE(0, 6) % (max - min)); },
    createHash(alg: string) {
      if (alg !== 'sha256') throw new Error(`unsupported hash ${alg}`);
      const h = sha256.create();
      const o = {
        update(d: string | Bytes) { h.update(bytes(d)); return o; },
        digest(enc?: 'hex') { const out = Buffer.from(h.digest()); return enc === 'hex' ? out.toString('hex') : out; },
      };
      return o;
    },
    createHmac(alg: string, key: Bytes) {
      if (alg !== 'sha256') throw new Error(`unsupported hmac ${alg}`);
      const h = hmac.create(sha256, key);
      const o = { update(d: string | Bytes) { h.update(bytes(d)); return o; }, digest() { return Buffer.from(h.digest()); } };
      return o;
    },
    hkdfSync(alg: string, ikm: Bytes, salt: Bytes, info: string | Bytes, len: number): ArrayBuffer {
      if (alg !== 'sha256') throw new Error(`unsupported hkdf ${alg}`);
      const out = hkdf(sha256, ikm, salt, bytes(info), len);
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    },
    generateKeyPairSync(type: string) {
      if (type !== 'x25519') throw new Error(`unsupported key type ${type}`);
      const priv = random(32);
      return { privateKey: new Key('private', priv), publicKey: new Key('public', x25519.getPublicKey(priv)) };
    },
    createPublicKey(o: unknown) {
      if (o instanceof Key) return o.kind === 'public' ? o : new Key('public', x25519.getPublicKey(o.raw));
      return new Key('public', fromDer(o, SPKI));
    },
    createPrivateKey(o: unknown) { return new Key('private', fromDer(o, PKCS8)); },
    diffieHellman(o: { privateKey: Key; publicKey: Key }) {
      const s = x25519.getSharedSecret(o.privateKey.raw, o.publicKey.raw);
      if (s.every((b) => b === 0)) throw new Error('bad key');   // Node (OpenSSL) refuses an all-zero result too
      return Buffer.from(s);
    },
    createCipheriv(alg: string, key: Bytes, iv: Bytes) { if (alg !== 'aes-256-gcm') throw new Error(`unsupported cipher ${alg}`); return aead('enc', key, iv); },
    createDecipheriv(alg: string, key: Bytes, iv: Bytes) { if (alg !== 'aes-256-gcm') throw new Error(`unsupported cipher ${alg}`); return aead('dec', key, iv); },
    timingSafeEqual(a: Bytes, b: Bytes) {
      if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
      let d = 0;
      for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
      return d === 0;
    },
  };
}
