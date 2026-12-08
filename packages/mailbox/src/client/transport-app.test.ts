import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { APP_HEADER } from '../protocol/version.js';
import { CHALLENGE_HEADER, LEVEL_HEADER, POW_HEADER } from '../protocol/pow.js';
import { Receiver, type ReceiveState } from './receive.js';
import { Sender, type SendState } from './send.js';
import { Transport } from './transport.js';

type Fetch = (r: Request) => Promise<Response>;
const WORDS = Array.from({ length: 7776 }, (_, i) => `w${i}`);
const until = async (pred: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 5)); }
};
function fakeRelay(seen: Headers[]): Fetch {
  return async (req) => {
    seen.push(req.headers);
    return new Response('{"ok":true}', { status: 200, headers: { [CHALLENGE_HEADER]: 'ch', [LEVEL_HEADER]: '8', 'content-type': 'application/json' } });
  };
}

describe('transport options for the TV', () => {
  it('sends the app header only when asked', async () => {
    const seen: Headers[] = [];
    await new Transport({ base: 'http://r', version: '1.0.0', fetch: fakeRelay(seen), app: 'tv' }).get('/v1/x');
    await new Transport({ base: 'http://r', version: '0.18.0', fetch: fakeRelay(seen) }).get('/v1/x');
    expect(seen[0].get(APP_HEADER)).toBe('tv');
    expect(seen[1].get(APP_HEADER)).toBeNull();
  });

  it('uses the given proof-of-work solver, at the relay level, with the challenge', async () => {
    const seen: Headers[] = []; const calls: [string, number][] = [];
    const t = new Transport({ base: 'http://r', version: '1.0.0', fetch: fakeRelay(seen), app: 'tv', solvePow: async (input, bits) => { calls.push([input, bits]); return '42'; } });
    await t.post('/v1/knock', { commitment: 'c' }, true);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(8);
    expect(calls[0][0]).toContain('|ch|/v1/knock|');
    expect(seen.at(-1)!.get(POW_HEADER)).toBe('ch.42');
  });

  it('stop() aborts the solver through its signal, and the request ends as cancelled', async () => {
    const seen: Headers[] = []; let signal: AbortSignal | null = null;
    const t = new Transport({ base: 'http://r', version: '1.0.0', fetch: fakeRelay(seen), app: 'tv',
      solvePow: (_i, _b, s) => { signal = s; return new Promise((_, reject) => s.addEventListener('abort', () => reject(new Error('aborted')))); } });
    const sent = t.post('/v1/knock', {}, true);
    await until(() => signal !== null);
    t.stop();
    await expect(sent).rejects.toMatchObject({ code: 'cancelled' });
    expect(signal!.aborted).toBe(true);
  });

  it('a solver that fails on its own is not reported as cancelled', async () => {
    const t = new Transport({ base: 'http://r', version: '1.0.0', fetch: fakeRelay([]), app: 'tv', solvePow: async () => { throw new Error('native pool gone'); } });
    const e = await t.post('/v1/knock', {}, true).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as { code?: string }).code).not.toBe('cancelled');
  });

  it('a solver that ignores the stop still sends nothing afterwards', async () => {
    const seen: Headers[] = []; let finish: ((n: string) => void) | null = null;
    const t = new Transport({ base: 'http://r', version: '1.0.0', fetch: fakeRelay(seen), app: 'tv', solvePow: () => new Promise((res) => { finish = res; }) });
    const sent = t.post('/v1/knock', {}, true);
    await until(() => finish !== null);   // solving (after the hello)
    t.stop(); finish!('7');
    await expect(sent).rejects.toMatchObject({ code: 'cancelled' });
    expect(seen).toHaveLength(1);
  });

  it('a receiver may decide asynchronously; an async "not usable" fails the knock and never shows received', async () => {
    const { app } = createApp({ powBits: 4, minVersion: '0.17.0' });
    const f: Fetch = (r) => Promise.resolve(app.fetch(r));
    const t = () => new Transport({ base: 'http://mailbox', version: '0.17.0', bits: 4, fetch: f });
    const rx: ReceiveState[] = []; const tx: SendState[] = [];
    const receiver = new Receiver(t(), WORDS, (s) => rx.push(s), { pollMs: 5, accept: async () => { await new Promise((x) => setTimeout(x, 5)); return false; } });
    const sender = new Sender(t(), WORDS, (s) => tx.push(s), { pollMs: 5 });
    void receiver.start();
    await until(() => receiver.state.step === 'code');
    void sender.ring((receiver.state as { code: string }).code);
    await until(() => receiver.state.step === 'words' && sender.state.step === 'words');
    receiver.confirmWords();
    void sender.confirm(Buffer.from('the setup'));
    await until(() => receiver.state.step === 'failed');
    expect(rx.map((s) => s.step)).not.toContain('received');
    await until(() => sender.state.step === 'failed');
    expect(sender.state).toEqual({ step: 'failed', reason: 'unreadable' });
  });

  it('a receiver accepting asynchronously gets the payload', async () => {
    const { app } = createApp({ powBits: 4, minVersion: '0.17.0' });
    const f: Fetch = (r) => Promise.resolve(app.fetch(r));
    const t = () => new Transport({ base: 'http://mailbox', version: '0.17.0', bits: 4, fetch: f });
    const receiver = new Receiver(t(), WORDS, () => {}, { pollMs: 5, accept: async (p) => p.toString() === 'the setup' });
    const sender = new Sender(t(), WORDS, () => {}, { pollMs: 5 });
    void receiver.start();
    await until(() => receiver.state.step === 'code');
    void sender.ring((receiver.state as { code: string }).code);
    await until(() => receiver.state.step === 'words' && sender.state.step === 'words');
    receiver.confirmWords();
    void sender.confirm(Buffer.from('the setup'));
    await until(() => receiver.state.step === 'received');
    expect((receiver.state as { payload: Buffer }).payload.toString()).toBe('the setup');
  });

  it('cancelled while an async accept is still deciding: stays cancelled, never received', async () => {
    const { app } = createApp({ powBits: 4, minVersion: '0.17.0' });
    const f: Fetch = (r) => Promise.resolve(app.fetch(r));
    const t = () => new Transport({ base: 'http://mailbox', version: '0.17.0', bits: 4, fetch: f });
    let deciding = false; let decide: (ok: boolean) => void = () => {};
    const rx: ReceiveState[] = [];
    const receiver = new Receiver(t(), WORDS, (s) => rx.push(s), { pollMs: 5, accept: () => new Promise<boolean>((res) => { deciding = true; decide = res; }) });
    const sender = new Sender(t(), WORDS, () => {}, { pollMs: 5 });
    void receiver.start();
    await until(() => receiver.state.step === 'code');
    void sender.ring((receiver.state as { code: string }).code);
    await until(() => receiver.state.step === 'words' && sender.state.step === 'words');
    receiver.confirmWords();
    void sender.confirm(Buffer.from('the setup'));
    await until(() => deciding);
    await receiver.cancel();
    decide(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(receiver.state).toEqual({ step: 'failed', reason: 'cancelled' });
    expect(rx.map((s) => s.step)).not.toContain('received');
  });

  it('the receive path never imports the protocol index (it pulls in sync and node:zlib)', () => {
    for (const f of ['receive.ts', 'transport.ts']) expect(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).not.toMatch(/protocol\/index/);
  });
});
