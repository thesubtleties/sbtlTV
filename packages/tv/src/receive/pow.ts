// The relay's proof-of-work on the native side (Pow.kt, its own thread): one id per search, cancelled when the
// transport stops (its AbortSignal).
import type { PowSolver } from '@sbtltv/mailbox/client/transport';

interface NativePow { solvePow(input: string, bits: number, start: number, id: number): Promise<string>; cancelPow(id: number): void }

let nextId = 1;
/** `random` picks where the search starts: not a secret (pow.ts does the same), so Math.random is fine. */
export function makeNativePow(native: NativePow, random: () => number = Math.random): PowSolver {
  return async (input, bits, signal) => {
    if (signal.aborted) throw new Error('stopped');
    const id = nextId++;
    const stop = () => native.cancelPow(id);
    signal.addEventListener('abort', stop, { once: true });
    try { return await native.solvePow(input, bits, Math.floor(random() * 2 ** 47), id); }
    finally { signal.removeEventListener('abort', stop); }
  };
}
