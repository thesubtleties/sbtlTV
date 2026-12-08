/** Test helpers: a proof-of-work header the way the app makes one (challenge from the server's hello), and knock helpers. */
import { POW_HEADER, VERSION_HEADER, checkPow, powInput, solvePow } from '../src/protocol';
import { Transport, type TransportOpts } from '../src/client/transport';
import type { ReceiveState } from '../src/client/receive';

type Fetcher = { fetch: (r: Request) => Response | Promise<Response> };

export async function challengeOf(app: Fetcher, version = '0.17.0'): Promise<string> {
  const res = await app.fetch(new Request('http://mailbox/v1/hello', { headers: { [VERSION_HEADER]: version } }));
  return ((await res.json()) as { challenge: string }).challenge;
}

/** The proof header value for this exact request; `exact` = exactly `bits` zero bits (no lucky overshoot). */
export async function proof(app: Fetcher, path: string, text: string, bits: number, version = '0.17.0', exact = false, challenge?: string): Promise<string> {
  const ch = challenge ?? await challengeOf(app, version);
  const input = powInput(path, text, ch, version);
  let nonce = solvePow(input, bits);
  while (exact && checkPow(input, nonce, bits + 1)) nonce = solvePow(input, bits);
  return `${ch}.${nonce}`;
}

export { POW_HEADER, VERSION_HEADER };

export type Fetch = (r: Request) => Promise<Response>;
export const WORDS = Array.from({ length: 7776 }, (_, i) => `w${i}`);
/** Waits for a condition; well under the test timeout, so a miss fails as 'timeout', not as a stuck test. */
export const until = async (pred: () => boolean, ms = 2000) => {
  const t0 = Date.now();
  while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 5)); }
};
export const transport = (fetch: Fetch, extra: Partial<TransportOpts> = {}) =>
  new Transport({ base: 'http://mailbox', version: '0.17.0', bits: 4, fetch, ...extra });
export const codeOf = (s: ReceiveState<unknown>) => (s as { code: string }).code;
