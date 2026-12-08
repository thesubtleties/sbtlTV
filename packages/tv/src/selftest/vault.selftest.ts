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
  { name: 'native proof-of-work: 20 bits in under 5 s, and the JS check agrees', run: async () => {
    const input = 'sbtl-pow2|1.0.0|ch|/v1/knock|x|'; const t0 = Date.now();
    const nonce = await native.solvePow(input, 20, 0, 9001);
    const ms = Date.now() - t0; console.log(`SETUP pow20 ${ms} ms`);
    assertEq(checkPow(input, nonce, 20), true, 'JS check');
    if (ms > 5000) throw new Error(`too slow: ${ms} ms`);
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
