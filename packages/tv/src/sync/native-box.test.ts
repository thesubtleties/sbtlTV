import { describe, expect, it } from 'vitest';
import { deriveGroup, newDeviceId, nodeBoxCodec, openBox, sealBox } from '@sbtltv/mailbox/protocol/sync';
import { nativeBoxCodec } from './native-box';
import { randomBytes } from 'node:crypto';

// A stand-in for the Kotlin box (SyncBox.kt, checked by JUnit against Node's): the protocol's own seal/open over the
// base64 the TurboModule passes, so this pins what the codec hands across.
const fake = {
  calls: [] as string[],
  openBoxSync(sealedB64: string, keyB64: string, aadB64: string, max: number) {
    this.calls.push(`open ${Buffer.from(aadB64, 'base64').toString()} ${max}`);
    const [, groupId, deviceId] = Buffer.from(aadB64, 'base64').toString().split('|');
    return openBox(Buffer.from(keyB64, 'base64'), groupId, deviceId, Buffer.from(sealedB64, 'base64')).toString('utf8');
  },
  sealBoxSync(plain: string, keyB64: string, aadB64: string) {
    this.calls.push(`seal ${Buffer.from(aadB64, 'base64').toString()}`);
    const [, groupId, deviceId] = Buffer.from(aadB64, 'base64').toString().split('|');
    return sealBox(Buffer.from(keyB64, 'base64'), groupId, deviceId, Buffer.from(plain, 'utf8')).toString('base64');
  },
};

describe('the native box codec', () => {
  it("hands the box's key, its additional data and the cap across, and interoperates with Node's codec", () => {
    const { encKey, groupId } = deriveGroup(randomBytes(32)); const did = newDeviceId();
    const c = nativeBoxCodec(fake);
    const text = JSON.stringify({ v: 1, name: 'TV é' });
    expect(nodeBoxCodec.open(encKey, groupId, did, c.seal(encKey, groupId, did, text))).toBe(text);
    expect(c.open(encKey, groupId, did, nodeBoxCodec.seal(encKey, groupId, did, text))).toBe(text);
    expect(fake.calls).toEqual([`seal sbtl-box|${groupId}|${did}|1`, `open sbtl-box|${groupId}|${did}|1 ${16 * 1024 * 1024}`]);
  });
});
