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
  { name: 'native proof-of-work gives valid nonces; effective rate logged', run: async () => {
    // Searched one by one from 0, these take 602,551 hashes in all (found with Node). Several threads may find another
    // valid nonce first, so: each must pass the JS check, and the rate is that work over the time taken.
    const t0 = Date.now();
    for (let i = 0; i < 8; i++) {
      const input = `sbtl-pow2|1.0.0|rate-${i}|/v1/knock|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|`;
      const nonce = await native.solvePow(input, 16, 0, 9100 + i);
      assertEq(checkPow(input, nonce, 16), true, `JS check ${i}`);
    }
    const ms = Date.now() - t0; const rate = Math.round(602551 / (ms / 1000));
    console.log(`SETUP pow-rate effective ${rate} hashes/s (${ms} ms; base level 20 bits ~ ${(2 ** 20 / rate).toFixed(1)} s on average)`);
  } },
  { name: 'native proof-of-work, long searches (the size of a real code): effective rate logged', run: async () => {
    // Three 20-bit searches: 4,598,841 hashes one by one from 0 (found with Node); long enough for the JIT to settle
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) {
      const input = `sbtl-pow2|1.0.0|long-${i}|/v1/knock|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|`;
      assertEq(checkPow(input, await native.solvePow(input, 20, 0, 9200 + i), 20), true, `JS check ${i}`);
    }
    const ms = Date.now() - t0; const rate = Math.round(4598841 / (ms / 1000));
    console.log(`SETUP pow-rate-long effective ${rate} hashes/s (${ms} ms; base level 20 bits ~ ${(2 ** 20 / rate).toFixed(1)} s on average)`);
  } },
  { name: 'cancelPow stops a search', run: async () => {
    const p = native.solvePow('sbtl-pow2|x|', 60, 0, 9002);
    setTimeout(() => native.cancelPow(9002), 200);
    // Bounded: a cancel that doesn't work fails here instead of hanging the self-test
    const outcome = await Promise.race([p.then(() => 'found', (e: Error) => `rejected: ${e.message}`), new Promise<string>((r) => setTimeout(() => r('still running'), 3000))]);
    assertEq(outcome, 'rejected: stopped', 'stopped');
  } },
  // Owner (2026-12-07): ~2.5 s is accepted with a natively-driven spinner; this guards against it getting much worse.
  { name: 'knock crypto through the shim (X25519, HKDF, AES-GCM) under 5 s', run: async () => {
    const t0 = Date.now();
    const r = newReceiverSecret(); const g = newKeyPair(); const k = dropKey(r.keys, g.publicRaw, r.commitment);
    assertEq(open(k, seal(k, Buffer.from('x'), Buffer.from('a')), Buffer.from('a')).toString(), 'x', 'seal/open');
    const ms = Date.now() - t0; console.log(`SETUP knock-crypto ${ms} ms`);
    if (ms > 5000) throw new Error(`too slow: ${ms} ms`);
  } },
  // A drop near the relay's 2 MB limit (desktop sends file playlists; the TV skips them), opened natively. Sealed here
  // in JS (slow, test only); its content isn't gzip, so the native unpack refuses it after the costly part (base64 and
  // AES-GCM), which is what is timed. In JS this took ~27 s of the JS thread.
  { name: 'a 2 MB drop opens natively (timed, logged)', run: async () => {
    const key = Buffer.from(native.randomBytes(32)); const aad = Buffer.from('sbtl-drop|x');
    const sealedB64 = seal(key, Buffer.from(native.randomBytes(2 * 1024 * 1024 - 64)), aad).toString('base64');
    const t0 = Date.now();
    let error = '';
    try { await native.openDrop(sealedB64, key.toString('base64'), aad.toString('base64'), 64 * 1024 * 1024); } catch (e) { error = (e as Error).message; }
    console.log(`SETUP drop-2mb native ${Date.now() - t0} ms (${error})`);
    if (/tag|mac|AEAD/i.test(error)) throw new Error(`the drop didn't open: ${error}`);
  } },
  { name: 'random bytes differ', run: async () => { assertEq(Array.from(native.randomBytes(16)).join() === Array.from(native.randomBytes(16)).join(), false, 'random'); } },
  { name: 'a drop that does not open is refused', run: async () => {
    let refused = false; try { await native.openDrop(Buffer.from('nope'.repeat(10)).toString('base64'), Buffer.alloc(32).toString('base64'), '', 1000); } catch { refused = true; }
    assertEq(refused, true, 'refused');
  } },
] };
