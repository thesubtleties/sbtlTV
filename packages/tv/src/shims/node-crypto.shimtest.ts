// Runs under vitest.shim.config.ts, where `node:crypto` is the TV's shim and the bare `crypto` specifier is still Node's
// own (the reference). The relay protocol files are the real ones, so this is the TV's knock crypto against Node's.
import * as real from 'crypto';
import { describe, expect, it } from 'vitest';
import { dropAad, dropKey, exportPrivate, keyPairFromPrivate, knockWords, newKeyPair, newReceiverSecret, open, seal } from '../../../mailbox/src/protocol/pairing';
import { checkPow, powInput } from '../../../mailbox/src/protocol/pow';
import { EFF_WORDS } from '../../../mailbox/src/protocol/eff-wordlist';

const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
function nodeDropKey(privDer: Buffer, theirPub: Buffer, salt: Buffer): Buffer {
  const shared = real.diffieHellman({ privateKey: real.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' }),
    publicKey: real.createPublicKey({ key: Buffer.concat([SPKI, theirPub]), format: 'der', type: 'spki' }) });
  return Buffer.from(real.hkdfSync('sha256', shared, salt, 'sbtl-drop', 32));
}
const nodeWords = (commitment: Buffer, giverPub: Buffer, receiverPub: Buffer) => {
  const h = real.createHash('sha256').update(Buffer.concat([commitment, giverPub, receiverPub])).digest();
  const b = Buffer.from(real.hkdfSync('sha256', h, Buffer.alloc(0), 'sbtl-sas', 6));
  return [0, 1, 2].map((i) => EFF_WORDS[b.readUInt16BE(i * 2) % EFF_WORDS.length]);
};

describe('the TV crypto shim matches Node', () => {
  it('drop key and the three words agree with Node for a TV receiver and a desktop giver', () => {
    const recv = newReceiverSecret();                                   // shim
    const giver = real.generateKeyPairSync('x25519');                   // Node
    const giverDer = giver.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer;
    const giverPub = Buffer.from((giver.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32));
    expect(dropKey(recv.keys, giverPub, recv.commitment).equals(nodeDropKey(giverDer, recv.keys.publicRaw, recv.commitment))).toBe(true);
    expect(knockWords(recv.commitment, giverPub, recv.keys.publicRaw, EFF_WORDS)).toEqual(nodeWords(recv.commitment, giverPub, recv.keys.publicRaw));
  });

  it('a drop sealed by Node opens with the shim, and the other way round', () => {
    const key = real.randomBytes(32); const aad = dropAad(Buffer.alloc(32, 3));
    const nonce = real.randomBytes(12); const c = real.createCipheriv('aes-256-gcm', key, nonce); c.setAAD(aad);
    const byNode = Buffer.concat([nonce, c.update(Buffer.from('from desktop')), c.final(), c.getAuthTag()]);
    expect(open(key, byNode, aad).toString()).toBe('from desktop');
    const byShim = seal(key, Buffer.from('from the tv'), aad);
    const d = real.createDecipheriv('aes-256-gcm', key, byShim.subarray(0, 12)); d.setAAD(aad); d.setAuthTag(byShim.subarray(-16));
    expect(Buffer.concat([d.update(byShim.subarray(12, -16)), d.final()]).toString()).toBe('from the tv');
  });

  it('a tampered drop or the wrong additional data does not open', () => {
    const key = Buffer.alloc(32, 7); const s = seal(key, Buffer.from('x'), Buffer.from('a'));
    const bad = Buffer.from(s); bad[13] ^= 1;
    expect(() => open(key, bad, Buffer.from('a'))).toThrow();
    expect(() => open(key, s, Buffer.from('b'))).toThrow();
  });

  it('private keys go through PKCS#8 as Node reads them', () => {
    const k = newKeyPair(); const again = keyPairFromPrivate(exportPrivate(k));
    expect(again.publicRaw.equals(k.publicRaw)).toBe(true);
    const nodePub = real.createPublicKey(real.createPrivateKey({ key: exportPrivate(k), format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }) as Buffer;
    expect(nodePub.subarray(-32).equals(k.publicRaw)).toBe(true);
  });

  it('proof-of-work input and check agree with Node', () => {
    const input = powInput('/v1/knock', '', 'ch', '1.0.0');
    expect(input).toBe('sbtl-pow2|1.0.0|ch|/v1/knock|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|');
    expect([checkPow(input, '843', 12), checkPow(input, '842', 12)]).toEqual([true, false]);
  });

  it('works where subarray gives a plain Uint8Array (Hermes has no typed-array species, so Buffer#subarray is not a Buffer)', () => {
    const orig = Buffer.prototype.subarray;
    Buffer.prototype.subarray = function (this: Buffer, start?: number, end?: number) {
      return new Uint8Array(this.buffer, this.byteOffset, this.length).subarray(start, end);
    } as typeof orig;
    try {
      const recv = newReceiverSecret(); const giver = newKeyPair();
      const k = dropKey(recv.keys, giver.publicRaw, recv.commitment);
      expect(k).toHaveLength(32);
      expect(open(k, seal(k, Buffer.from('x'), Buffer.from('a')), Buffer.from('a')).toString()).toBe('x');
      expect(keyPairFromPrivate(exportPrivate(giver)).publicRaw.equals(giver.publicRaw)).toBe(true);
    } finally { Buffer.prototype.subarray = orig; }
  });

  it('AES-256-GCM takes only a 32-byte key, as Node', () => {
    const key16 = Buffer.alloc(16, 1);
    expect(() => seal(key16, Buffer.from('x'), Buffer.from('a'))).toThrow();
    expect(() => real.createCipheriv('aes-256-gcm', key16, Buffer.alloc(12))).toThrow();
  });
  it('key DER must carry the right prefix (a public key is not a private one)', () => {
    const k = newKeyPair();
    const spki = Buffer.concat([SPKI, k.publicRaw]);
    expect(() => keyPairFromPrivate(spki)).toThrow();
  });

  it('an all-zero shared secret is refused, as Node refuses it', () => {
    expect(() => dropKey(newKeyPair(), Buffer.alloc(32), Buffer.alloc(32))).toThrow();
  });
});
