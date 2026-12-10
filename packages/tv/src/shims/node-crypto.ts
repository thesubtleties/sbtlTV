// What Metro gives `node:crypto` on the TV (metro.config.js): the shim with native random bytes (SecureRandom).
import { native } from '../native/sbtl-native';
import { makeNodeCrypto } from './node-crypto-core';

const c = makeNodeCrypto((n) => native.randomBytes(n));
export const { randomBytes, randomInt, createHash, createHmac, hkdfSync, generateKeyPairSync, createPublicKey, createPrivateKey, diffieHellman, createCipheriv, createDecipheriv, timingSafeEqual } = c;
