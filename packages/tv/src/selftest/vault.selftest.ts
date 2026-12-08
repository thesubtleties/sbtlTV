// The parts of receiving a setup only the device has: the Keystore box, the native proof-of-work, the relay crypto
// through the node:crypto shim under Hermes, and native random bytes.
import { Buffer } from 'buffer';
import { native } from '../native/sbtl-native';
import { assertEq, type SelfTestSuite } from './runner';
import { dropKey, newKeyPair, newReceiverSecret, open, seal } from '@sbtltv/mailbox/protocol/pairing';
import { checkPow } from '@sbtltv/mailbox/protocol/pow';

export const setupSuite: SelfTestSuite = { name: 'setup', tests: [
  { name: 'Keystore seals and opens; a damaged box is refused', run: async () => {
    const s = await native.sealSecret('héllo');
    assertEq(await native.openSecret(s), 'héllo', 'round trip');
    const damaged = Buffer.from(s, 'base64'); damaged[damaged.length - 1] ^= 1;
    let refused = false; try { await native.openSecret(damaged.toString('base64')); } catch { refused = true; }
    assertEq(refused, true, 'damaged box refused');
  } },
  { name: 'native proof-of-work finds the same nonces as Node, and its rate (logged)', run: async () => {
    // First nonce from 0 with >= 16 leading zero bits for rate-0..7, found with Node: 602,551 hashes in all
    const expected = [81117, 56325, 158512, 43202, 154428, 102242, 4719, 1998];
    const t0 = Date.now();
    for (let i = 0; i < expected.length; i++) {
      const input = `sbtl-pow2|1.0.0|rate-${i}|/v1/knock|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|`;
      const nonce = await native.solvePow(input, 16, 0, 9100 + i);
      assertEq(nonce, String(expected[i]), `nonce ${i}`);
      assertEq(checkPow(input, nonce, 16), true, `JS check ${i}`);
    }
    const ms = Date.now() - t0; const rate = Math.round(602551 / (ms / 1000));
    console.log(`SETUP pow-rate ${rate} hashes/s (${ms} ms; base level 20 bits ~ ${(2 ** 20 / rate).toFixed(1)} s on average)`);
  } },
  { name: 'cancelPow stops a search', run: async () => {
    const p = native.solvePow('sbtl-pow2|x|', 60, 0, 9002);
    setTimeout(() => native.cancelPow(9002), 200);
    let stopped = false; try { await p; } catch { stopped = true; }
    assertEq(stopped, true, 'stopped');
  } },
  { name: 'knock crypto through the shim (X25519, HKDF, AES-GCM) under 300 ms', run: async () => {
    const t0 = Date.now();
    const r = newReceiverSecret(); const g = newKeyPair(); const k = dropKey(r.keys, g.publicRaw, r.commitment);
    assertEq(open(k, seal(k, Buffer.from('x'), Buffer.from('a')), Buffer.from('a')).toString(), 'x', 'seal/open');
    const ms = Date.now() - t0; console.log(`SETUP knock-crypto ${ms} ms`);
    if (ms > 300) throw new Error(`too slow: ${ms} ms`);
  } },
  { name: 'random bytes differ', run: async () => { assertEq(Array.from(native.randomBytes(16)).join() === Array.from(native.randomBytes(16)).join(), false, 'random'); } },
  { name: 'capped gunzip refuses garbage', run: async () => {
    let refused = false; try { await native.gunzipText(Buffer.from('nope').toString('base64'), 1000); } catch { refused = true; }
    assertEq(refused, true, 'garbage refused');
  } },
] };
