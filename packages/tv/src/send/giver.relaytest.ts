// The TV as giver against the real relay app and a desktop-shaped receiver (Node's crypto and zlib here).
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '@sbtltv/mailbox/server/app';
import { Receiver, type ReceiveState } from '@sbtltv/mailbox/client/receive';
import { Transport, type Fetch } from '@sbtltv/mailbox/client/transport';
import { parseJoin } from '@sbtltv/mailbox/protocol/drop';
import { EFF_WORDS } from '@sbtltv/mailbox/eff-wordlist';
import type { Source } from '@sbtltv/core';
import { giveJoin, giveSetup, type GiveDeps } from './giver';
import type { SendState } from '@sbtltv/mailbox/client/send';

const until = async (f: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 5)); } };
const src: Source = { id: 'a1', name: 'Home', type: 'xtream', url: 'http://tv.example', username: 'u', password: 'p', enabled: true };

async function rig() {
  const { app } = createApp({ powBits: 2, minVersion: '0.17.0', minTvVersion: '1.0.0' });
  const fetch: Fetch = (r) => Promise.resolve(app.fetch(r as Request)) as ReturnType<Fetch>;
  const states: ReceiveState[] = [];
  const receiver = new Receiver(new Transport({ base: 'http://relay', version: '0.18.1', bits: 2, fetch }), EFF_WORDS, (s) => states.push(s), { pollMs: 5 });
  void receiver.start();
  await until(() => states.some((s) => s.step === 'code'));
  const code = (states.find((s) => s.step === 'code') as { code: string }).code;
  const deps: GiveDeps = { base: 'http://relay', fetch, bits: 2, pollMs: 5, log: () => {}, store: { sources: () => [src], apiKey: () => undefined, settings: () => ({}) } };
  return { receiver, states, code, deps };
}
const received = (states: ReceiveState[]) => JSON.parse(gunzipSync((states.find((s) => s.step === 'received') as { payload: Buffer }).payload).toString('utf8'));

describe('the TV gives', () => {
  it('a setup: same words both sides, the desktop gets the picked parts', async () => {
    const r = await rig(); const views: SendState[] = [];
    const g = giveSetup(r.deps, r.code.toLowerCase(), ['sources', 'logins'], (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'words') && r.receiver.state.step === 'words');
    expect((views.find((v) => v.step === 'words') as { words: string[] }).words).toEqual((r.receiver.state as { words: string[] }).words);
    g.confirmWords(); r.receiver.confirmWords();
    await until(() => views.some((v) => v.step === 'received'));
    expect(received(r.states)).toMatchObject({ platform: 'tv', includes: ['sources', 'logins'], sources: [{ id: 'a1', username: 'u', password: 'p' }] });
  });

  it("a join: the group's key and computers; picked up -> the engine waits for the new computer", async () => {
    const r = await rig(); const views: SendState[] = [];
    const join = { key: Buffer.alloc(32, 7).toString('base64'), computers: [{ id: 'a'.repeat(32), name: 'TV' }] };
    const engine = { giverSent: vi.fn(), abandonPending: vi.fn() };
    const g = await giveJoin({ ...r.deps, sync: { joinPayload: async () => join, engine } }, r.code, (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'words') && r.receiver.state.step === 'words');
    g.confirmWords(); r.receiver.confirmWords();
    await until(() => views.some((v) => v.step === 'received'));
    expect(parseJoin(received(r.states))).toEqual(join);
    expect([engine.giverSent.mock.calls.length, engine.abandonPending.mock.calls.length]).toEqual([1, 0]);
  });

  it('a join cancelled before the other side has it: the pending group is forgotten', async () => {
    const r = await rig(); const views: SendState[] = [];
    const engine = { giverSent: vi.fn(), abandonPending: vi.fn() };
    const g = await giveJoin({ ...r.deps, sync: { joinPayload: async () => ({ key: Buffer.alloc(32, 7).toString('base64'), computers: [{ id: 'a'.repeat(32), name: 'TV' }] }), engine } }, r.code, (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'words'));
    await g.cancel();
    expect(engine.abandonPending).toHaveBeenCalled();
    expect(engine.giverSent).not.toHaveBeenCalled();
  });

  it('a bad code fails at once', async () => {
    const r = await rig(); const views: SendState[] = [];
    giveSetup(r.deps, 'nope', ['sources'], (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'failed'));
    expect(views.at(-1)).toEqual({ step: 'failed', reason: 'not-found' });
  });
});
