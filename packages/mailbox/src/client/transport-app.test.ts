import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { APP_HEADER } from '../protocol/version.js';
import { CHALLENGE_HEADER, LEVEL_HEADER, POW_HEADER } from '../protocol/pow.js';
import { decodeB64, open } from '../protocol/pairing.js';
import { Receiver, type ReceiveState } from './receive.js';
import { Sender } from './send.js';
import { Transport } from './transport.js';
import { WORDS, codeOf, transport, until, type Fetch } from '../../test/support.js';

function fakeRelay(seen: Headers[]): Fetch {
  return async (req) => {
    seen.push(req.headers);
    return new Response('{"ok":true}', { status: 200, headers: { [CHALLENGE_HEADER]: 'ch', [LEVEL_HEADER]: '8', 'content-type': 'application/json' } });
  };
}

/** A real knock against the relay up to the drop: the receiver has confirmed the words and the giver has sent. */
async function knockTo(accept: (p: Buffer) => boolean | Promise<boolean>, wrap: (f: Fetch) => Fetch = (f) => f) {
  const { app } = createApp({ powBits: 4, minVersion: '0.17.0' });
  const urls: string[] = [];
  const f = wrap((r) => { urls.push(new URL(r.url).pathname); return Promise.resolve(app.fetch(r)); });
  const rx: ReceiveState[] = [];
  const receiver = new Receiver(transport(f), WORDS, (s) => rx.push(s), { pollMs: 5, accept });
  const sender = new Sender(transport(f), WORDS, () => {}, { pollMs: 5 });
  const run = receiver.start();
  await until(() => receiver.state.step === 'code');
  void sender.ring(codeOf(receiver.state));
  await until(() => receiver.state.step === 'words' && sender.state.step === 'words');
  receiver.confirmWords();
  void sender.confirm(Buffer.from('the setup'));
  return { receiver, sender, rx, run, urls };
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

});

describe('receiver: deciding asynchronously, and cancelling meanwhile', () => {
  it('an async "not usable" fails the knock and never shows received; the giver hears unreadable', async () => {
    const { receiver, sender, rx, run } = await knockTo(async () => { await new Promise((x) => setTimeout(x, 5)); return false; });
    await run;
    expect(receiver.state).toEqual({ step: 'failed', reason: 'broken' });
    expect(rx.map((s) => s.step)).not.toContain('received');
    await until(() => sender.state.step === 'failed');
    expect(sender.state).toEqual({ step: 'failed', reason: 'unreadable' });
  });

  it('an async yes gets the payload', async () => {
    const { receiver, run } = await knockTo(async (p) => p.toString() === 'the setup');
    await run;
    expect((receiver.state as { payload: Buffer }).payload.toString()).toBe('the setup');
  });

  it('an app can open the drop itself (the TV does it natively) and gets its own payload type', async () => {
    const { app } = createApp({ powBits: 4, minVersion: '0.17.0' });
    const f: Fetch = (r) => Promise.resolve(app.fetch(r));
    let seen: { sealed: string; key: number; aad: number } | null = null;
    const receiver = new Receiver<string>(transport(f), WORDS, () => {}, {
      pollMs: 5,
      openDrop: async (sealedB64, key, aad) => { seen = { sealed: sealedB64, key: key.length, aad: aad.length }; return open(key, decodeB64(sealedB64), aad).toString('utf8').toUpperCase(); },
      accept: async (text) => text === 'THE SETUP',
    });
    const sender = new Sender(transport(f), WORDS, () => {}, { pollMs: 5 });
    const run = receiver.start();
    await until(() => receiver.state.step === 'code');
    void sender.ring(codeOf(receiver.state));
    await until(() => receiver.state.step === 'words' && sender.state.step === 'words');
    receiver.confirmWords();
    void sender.confirm(Buffer.from('the setup'));
    await run;
    expect(receiver.state).toEqual({ step: 'received', payload: 'THE SETUP' });
    expect(seen).toMatchObject({ key: 32 });
  });

  it('a receiver runs once: starting it again throws (make a new one, so an old run can never touch a new knock)', async () => {
    const { receiver, run } = await knockTo(async () => true);
    await run;
    await expect(receiver.start()).rejects.toThrow('a Receiver runs once');
  });

  it('cancelled while the app is still deciding: stays cancelled, and no receipt is sent', async () => {
    let decide: (ok: boolean) => void = () => {}; let deciding = false;
    const { receiver, rx, run, urls } = await knockTo(() => new Promise<boolean>((res) => { deciding = true; decide = res; }));
    await until(() => deciding);
    await receiver.cancel();
    decide(true);
    await run;
    expect(receiver.state).toEqual({ step: 'failed', reason: 'cancelled' });
    expect(rx.map((s) => s.step)).not.toContain('received');
    expect(urls.some((u) => u.endsWith('/receipt'))).toBe(false);
  });

  it('cancelled while the receipt is on its way: stays cancelled', async () => {
    let release: () => void = () => {}; let held = false;
    const holdReceipt = (f: Fetch): Fetch => async (r) => {
      if (r.url.endsWith('/receipt')) { held = true; await new Promise<void>((res) => { release = res; }); }
      return f(r);
    };
    const { receiver, rx, run } = await knockTo(async () => true, holdReceipt);
    await until(() => held);
    await receiver.cancel();
    release();
    await run;
    expect(receiver.state).toEqual({ step: 'failed', reason: 'cancelled' });
    expect(rx.map((s) => s.step)).not.toContain('received');
  });

  it('the receive path never imports the protocol index (it pulls in sync and node:zlib)', () => {
    for (const f of ['receive.ts', 'transport.ts']) expect(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).not.toMatch(/protocol\/index/);
  });
});
