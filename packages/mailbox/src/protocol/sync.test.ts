// packages/mailbox/src/protocol/sync.test.ts
import { hkdfSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newKeyPair, seal } from './pairing.js';
import {
  BOX_PAD, base64Bytes, deriveGroup, nodeBoxCodec, exportPrivate, keyPairFromPrivate, newDeviceId, openBox, openRekey, sealBox, sealRekey, tokenHash,
} from './sync.js';

describe('deriveGroup', () => {
  it('is deterministic and separates its outputs', () => {
    const K = randomBytes(32);
    const a = deriveGroup(K), b = deriveGroup(K);
    expect(a).toEqual(b);
    expect(a.groupId).toMatch(/^[0-9a-f]{32}$/);
    expect(a.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.encKey.length).toBe(32);
    expect(deriveGroup(randomBytes(32)).groupId).not.toBe(a.groupId);
    expect(tokenHash(a.accessToken).length).toBe(32);
  });

  it("the access token is exactly Node's base64url of the derived bytes (the relay knows groups by its hash)", () => {
    for (let i = 0; i < 200; i++) {
      const K = randomBytes(32);
      expect(deriveGroup(K).accessToken).toBe(Buffer.from(hkdfSync('sha256', K, Buffer.alloc(0), 'sbtl-sync-token', 32)).toString('base64url'));
    }
  });

  it('the token never needs a Node-only Buffer encoding (the TV has none)', () => {
    const real = Buffer.prototype.toString;
    Buffer.prototype.toString = function (this: Buffer, enc?: BufferEncoding, ...rest: number[]) {
      if (enc === 'base64url') throw new TypeError('Unknown encoding: base64url');
      return real.call(this, enc, ...rest);
    } as typeof real;
    try { expect(() => deriveGroup(randomBytes(32))).not.toThrow(); } finally { Buffer.prototype.toString = real; }
  });
});

describe('box codec (boxes travel as base64 text; the TV opens and seals them natively)', () => {
  const { encKey, groupId } = deriveGroup(randomBytes(32));
  const did = newDeviceId();
  it("the Node codec is sealBox/openBox over base64 and the box's JSON text", () => {
    const text = JSON.stringify({ v: 1, name: 'é and 日本' });
    const sealed = nodeBoxCodec.seal(encKey, groupId, did, text);
    expect(openBox(encKey, groupId, did, Buffer.from(sealed, 'base64')).toString('utf8')).toBe(text);
    expect(nodeBoxCodec.open(encKey, groupId, did, sealBox(encKey, groupId, did, Buffer.from(text)).toString('base64'))).toBe(text);
    expect(() => nodeBoxCodec.open(encKey, groupId, newDeviceId(), sealed)).toThrow();
  });
  it('base64Bytes is the decoded size, padding included', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 16_384, 1_048_576]) expect(base64Bytes(Buffer.alloc(n).toString('base64'))).toBe(n);
  });
});

describe('boxes', () => {
  const K = randomBytes(32);
  const { encKey, groupId } = deriveGroup(K);
  const did = newDeviceId();
  it('round-trips and pads to 16 KB steps', () => {
    const plain = Buffer.from(JSON.stringify({ hello: 'x'.repeat(100) }));
    const sealed = sealBox(encKey, groupId, did, plain);
    expect(sealed.length % BOX_PAD).toBe(0);
    expect(openBox(encKey, groupId, did, sealed)).toEqual(plain);
  });
  it('uses a fresh nonce each time', () => {
    const plain = Buffer.from('same');
    expect(sealBox(encKey, groupId, did, plain).equals(sealBox(encKey, groupId, did, plain))).toBe(false);
  });
  it('refuses a box moved to another computer or group, or tampered', () => {
    const sealed = sealBox(encKey, groupId, did, Buffer.from('x'));
    expect(() => openBox(encKey, groupId, newDeviceId(), sealed)).toThrow();
    expect(() => openBox(encKey, deriveGroup(randomBytes(32)).groupId, did, sealed)).toThrow();
    const bad = Buffer.from(sealed); bad[40] ^= 1;
    expect(() => openBox(encKey, groupId, did, bad)).toThrow();
  });
  it('a large box stays a whole number of steps', () => {
    const sealed = sealBox(encKey, groupId, did, randomBytes(40_000));
    expect(sealed.length % BOX_PAD).toBe(0);
  });
});

describe('rekey', () => {
  const oldK = randomBytes(32), newK = randomBytes(32);
  const { encKey: oldEnc, groupId: oldGid } = deriveGroup(oldK);
  const device = newKeyPair();
  const did = newDeviceId();
  it('opens for the computer it was sealed to', () => {
    const sealed = sealRekey(device.publicRaw, oldEnc, newK, oldGid, did);
    expect(openRekey(device, oldEnc, sealed, oldGid, did)).toEqual(newK);
  });
  it("can't be opened by another computer, for another id, or forged without the old key", () => {
    const sealed = sealRekey(device.publicRaw, oldEnc, newK, oldGid, did);
    expect(() => openRekey(newKeyPair(), oldEnc, sealed, oldGid, did)).toThrow();
    expect(() => openRekey(device, oldEnc, sealed, oldGid, newDeviceId())).toThrow();
    const forged = sealRekey(device.publicRaw, randomBytes(32), newK, oldGid, did);
    expect(() => openRekey(device, oldEnc, forged, oldGid, did)).toThrow();
  });
});

describe('device keys', () => {
  it('survive export and import', () => {
    const k = newKeyPair();
    const back = keyPairFromPrivate(exportPrivate(k));
    expect(back.publicRaw).toEqual(k.publicRaw);
  });
});

describe('what the relay sees gives nothing away (lens 7)', () => {
  it('the access token is not the box key, and neither starts with the group id', () => {
    const g = deriveGroup(randomBytes(32));
    const token = Buffer.from(g.accessToken, 'base64url');
    expect(g.encKey.equals(token)).toBe(false);
    expect(token.subarray(0, 16).toString('hex')).not.toBe(g.groupId);
    expect(g.encKey.subarray(0, 16).toString('hex')).not.toBe(g.groupId);
  });
});

describe('box limits (lens 7)', () => {
  const { encKey, groupId } = deriveGroup(randomBytes(32));
  const did = newDeviceId();
  it('refuses a box that unpacks to more than 16 MB', () => {
    const sealed = sealBox(encKey, groupId, did, Buffer.alloc(17 * 1024 * 1024));
    expect(() => openBox(encKey, groupId, did, sealed)).toThrow();
  });
  it('refuses a box whose length frame runs past its end', () => {
    const padded = Buffer.alloc(BOX_PAD - 28);
    padded.writeUInt32BE(BOX_PAD, 0);
    const sealed = seal(encKey, padded, Buffer.from(`sbtl-box|${groupId}|${did}|1`));
    expect(() => openBox(encKey, groupId, did, sealed)).toThrow('bad box');
  });
});

describe('rekey pick-up proof and key separation (review A)', () => {
  it('only the new key gives the pick-up proof; the relay keeps just its hash', async () => {
    const { ackProof, ackHash } = await import('./sync.js');
    const newK = randomBytes(32), did = newDeviceId();
    expect(ackHash(ackProof(newK, did)).equals(ackHash(ackProof(newK, did)))).toBe(true);
    expect(ackProof(newK, did).equals(ackProof(randomBytes(32), did))).toBe(false);
    expect(ackProof(newK, did).equals(ackProof(newK, newDeviceId()))).toBe(false);
  });
  it('the rekey proof key is separate from the box key', () => {
    const g = deriveGroup(randomBytes(32));
    expect(g.macKey.length).toBe(32);
    expect(g.macKey.equals(g.encKey)).toBe(false);
  });
});
