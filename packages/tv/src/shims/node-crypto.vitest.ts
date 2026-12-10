// The same shim under vitest (Node's webcrypto for random bytes): what vitest.shim.config.ts gives `node:crypto`.
import { makeNodeCrypto } from './node-crypto-core';

const c = makeNodeCrypto((n) => globalThis.crypto.getRandomValues(new Uint8Array(n)));
export const { randomBytes, randomInt, createHash, createHmac, hkdfSync, generateKeyPairSync, createPublicKey, createPrivateKey, diffieHellman, createCipheriv, createDecipheriv, timingSafeEqual } = c;
