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
    const sync = { giverSent: vi.fn(), abandonPending: vi.fn() };
    const g = await giveJoin({ ...r.deps, sync: { ...sync, joinPayload: async () => join } }, r.code, (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'words') && r.receiver.state.step === 'words');
    g.confirmWords(); r.receiver.confirmWords();
    await until(() => views.some((v) => v.step === 'received'));
    expect(parseJoin(received(r.states))).toEqual(join);
    expect([sync.giverSent.mock.calls.length, sync.abandonPending.mock.calls.length]).toEqual([1, 0]);
  });

  it('a join cancelled before the other side has it: the pending group is forgotten', async () => {
    const r = await rig(); const views: SendState[] = [];
    const sync = { giverSent: vi.fn(), abandonPending: vi.fn() };
    const g = await giveJoin({ ...r.deps, sync: { ...sync, joinPayload: async () => ({ key: Buffer.alloc(32, 7).toString('base64'), computers: [{ id: 'a'.repeat(32), name: 'TV' }] }) } }, r.code, (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'words'));
    await g.cancel();
    expect(sync.abandonPending).toHaveBeenCalled();
    expect(sync.giverSent).not.toHaveBeenCalled();
  });

  it('a bad code fails at once', async () => {
    const r = await rig(); const views: SendState[] = [];
    giveSetup(r.deps, 'nope', ['sources'], (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'failed'));
    expect(views.at(-1)).toEqual({ step: 'failed', reason: 'not-found' });
  });
  it('a join that ends before anyone has it forgets the pending group; one already picked up is kept on cancel (review)', async () => {
    const r = await rig(); const views: SendState[] = [];
    const sync = { giverSent: vi.fn(), abandonPending: vi.fn(), joinPayload: async () => ({ key: Buffer.alloc(32, 7).toString('base64'), computers: [{ id: 'a'.repeat(32), name: 'TV' }] }) };
    await giveJoin({ ...r.deps, sync }, 'nope', (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'failed'));
    expect(sync.abandonPending).toHaveBeenCalledTimes(1);
    const r2 = await rig(); const v2: SendState[] = [];
    const sync2 = { ...sync, giverSent: vi.fn(), abandonPending: vi.fn() };
    const g = await giveJoin({ ...r2.deps, sync: sync2 }, r2.code, (v) => v2.push(v));
    await until(() => v2.some((v) => v.step === 'words') && r2.receiver.state.step === 'words');
    g.confirmWords(); r2.receiver.confirmWords();
    await until(() => v2.some((v) => v.step === 'received'));
    await g.cancel();
    expect([sync2.giverSent.mock.calls.length, sync2.abandonPending.mock.calls.length]).toEqual([1, 0]);
  });
});
