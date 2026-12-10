// The TV's receive session against the real relay app and the real desktop Sender (Node's crypto on both sides here;
// the TV shim's parity with Node is src/shims/node-crypto.shimtest.ts).
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeB64, open } from '@sbtltv/mailbox/protocol/pairing';
import { describe, expect, it } from 'vitest';
import { createApp } from '@sbtltv/mailbox/server/app';
import { Sender, type SendState } from '@sbtltv/mailbox/client/send';
import { Transport } from '@sbtltv/mailbox/client/transport';
import { EFF_WORDS } from '@sbtltv/mailbox/eff-wordlist';
import { openSettingsStore, type StoreFiles } from '../settings/store';
import { startReceive, type ReceiveDeps, type SessionView } from './session';
import { packJoin } from '@sbtltv/mailbox/protocol/drop';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';

const mem = (): StoreFiles => { const m = new Map<string, string>(); return { read: async (p) => m.get(p) ?? null, writeAtomic: async (p, t) => { m.set(p, t); } }; };
const until = async (f: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 5)); } };
// What the TV's native openDrop does (Drop.kt), with Node: strict base64, AES-GCM open, capped gunzip
const openDrop = async (sealedB64: string, key: Uint8Array, aad: Uint8Array) => gunzipSync(open(Buffer.from(key), decodeB64(sealedB64), Buffer.from(aad)), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');

async function rig(payload: Buffer, failSeals = 0, sync?: ReceiveDeps['sync']) {
  const { app } = createApp({ powBits: 2, minVersion: '0.17.0', minTvVersion: '1.0.0' });
  const fetch = (r: Request) => Promise.resolve(app.fetch(r));
  let fails = failSeals;
  const store = await openSettingsStore({ files: mem(), vault: { seal: async (t) => { if (fails > 0) { fails--; throw new Error('keystore busy'); } return t; }, open: async (t) => t, reset: async () => {} }, dir: '/d', newId: () => 'n' });
  const views: SessionView[] = [];
  const session = startReceive({ base: 'http://relay', store, fetch, openDrop, pollMs: 5, ...(sync && { sync }) }, (v) => views.push(v));
  await until(() => views.some((v) => v.step === 'code'));
  const code = (views.find((v) => v.step === 'code') as { code: string }).code;
  const sent: SendState[] = [];
  const sender = new Sender(new Transport({ base: 'http://relay', version: '0.18.0', bits: 2, fetch }), EFF_WORDS, (s) => sent.push(s), { pollMs: 5 });
  void sender.ring(code);
  await until(() => views.some((v) => v.step === 'words') && sender.state.step === 'words');
  const tvWords = (views.find((v) => v.step === 'words') as { words: string[] }).words;
  expect(tvWords).toEqual((sender.state as { words: string[] }).words);
  session.confirmWords();
  void sender.confirm(payload);
  return { session, views, store, sender };
}
const setup = { app: '0.18.0', exportedAt: 'x', platform: 'linux', includes: ['sources', 'logins'],
  sources: [{ id: 'a1', name: 'Home', type: 'xtream', url: 'http://tv.example', username: 'u', password: 'p', enabled: true }] };

describe('receiving a desktop setup on the TV', () => {
  it('code shown as XXXX-XXXX, same words, preview, and nothing stored until accept', async () => {
    const { session, views, store, sender } = await rig(gzipSync(Buffer.from(JSON.stringify(setup))));
    expect((views.find((v) => v.step === 'code') as { code: string }).code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    await until(() => views.some((v) => v.step === 'preview'));
    expect((views.find((v) => v.step === 'preview') as { lines: string[] }).lines).toEqual(['Adds Home (Xtream, tv.example) with its login']);
    expect(store.summaries()).toEqual([]);
    await until(() => sender.state.step === 'received');
    await session.accept();
    expect(store.sources()[0]).toMatchObject({ id: 'a1', password: 'p' });
    expect(views.at(-1)).toEqual({ step: 'applied' });
  });

  it('unusable payloads (a Sync join, not gzip, bad JSON, not a setup) are refused, change nothing, and the giver hears unreadable', async () => {
    for (const bad of [gzipSync(Buffer.from(JSON.stringify({ sbtlSync: 1, key: 'k', computers: [] }))), Buffer.from('nope'), gzipSync(Buffer.from('{')), gzipSync(Buffer.from('{"app":1}'))]) {
      const { views, store, sender } = await rig(bad);
      await until(() => views.some((v) => v.step === 'failed'));
      expect(store.summaries()).toEqual([]);
      await until(() => sender.state.step === 'failed');
      expect(sender.state).toEqual({ step: 'failed', reason: 'unreadable' });
    }
  });

  it('cancel before accept stores nothing', async () => {
    const { session, views, store } = await rig(gzipSync(Buffer.from(JSON.stringify(setup))));
    await until(() => views.some((v) => v.step === 'preview'));
    await session.cancel();
    await session.accept();
    expect(store.summaries()).toEqual([]);
  });

  it('a failed save on accept keeps the setup to try again, and says so', async () => {
    const { session, views, store } = await rig(gzipSync(Buffer.from(JSON.stringify(setup))), 1);
    await until(() => views.some((v) => v.step === 'preview'));
    await session.accept();
    expect(views.at(-1)).toEqual({ step: 'apply-failed', reason: 'keystore busy' });
    expect(store.summaries()).toEqual([]);
    await session.accept();
    expect(views.at(-1)).toEqual({ step: 'applied' });
    expect(store.sources()[0]).toMatchObject({ id: 'a1', password: 'p' });
  });

  it('pressing Accept twice applies once', async () => {
    const { session, views, store } = await rig(gzipSync(Buffer.from(JSON.stringify(setup))));
    await until(() => views.some((v) => v.step === 'preview'));
    let saves = 0; store.onChange(() => saves++);
    await Promise.all([session.accept(), session.accept()]);
    expect(saves).toBe(1);
    expect(views.filter((v) => v.step === 'applied')).toHaveLength(1);
  });

  it('the TV says which app it is', async () => {
    const seen: string[] = [];
    const { app } = createApp({ powBits: 2, minVersion: '0.17.0', minTvVersion: '9.0.0' });
    const store = await openSettingsStore({ files: mem(), vault: { seal: async (t) => t, open: async (t) => t, reset: async () => {} }, dir: '/d', newId: () => 'n' });
    const views: SessionView[] = [];
    startReceive({ base: 'http://relay', store, fetch: (r) => { seen.push(r.headers.get('x-sbtltv-app') ?? ''); return Promise.resolve(app.fetch(r)); }, openDrop, pollMs: 5 }, (v) => views.push(v));
    await until(() => views.some((v) => v.step === 'failed'));
    expect(views.at(-1)).toEqual({ step: 'failed', reason: 'update' });   // the TV floor (9.0.0) applies, not desktop's
    expect(seen.every((h) => h === 'tv')).toBe(true);
  });

  describe('a Sync join (Add a computer on the other side)', () => {
    const join = { key: Buffer.alloc(32, 7).toString('base64'), computers: [{ id: 'a'.repeat(32), name: 'Linux PC' }, { id: 'b'.repeat(32), name: 'Mac' }] };
    const syncRig = (status = 'off', fail?: Error) => {
      const joined: unknown[] = [];
      const sync = { view: () => ({ status }) as never, activateJoin: async (j: unknown) => { if (fail) throw fail; joined.push(j); } };
      return { sync, joined };
    };

    it('previews the computers and parts, joins on accept, and stores no setup', async () => {
      const s = syncRig();
      const { session, views, store, sender } = await rig(packJoin(join), 0, s.sync);
      await until(() => views.some((v) => v.step === 'preview'));
      expect((views.find((v) => v.step === 'preview') as { lines: string[] }).lines).toEqual(['Join Sync with: Linux PC, Mac (watchlist, progress, favorites)']);
      await until(() => sender.state.step === 'received');
      expect(s.joined).toEqual([]);
      await session.accept();
      expect([s.joined, views.at(-1), store.summaries()]).toEqual([[join], { step: 'applied' }, []]);
    });

    it.each(['active', 'pending'])('the preview says it leaves the current group when %s (Review Focus 4)', async (status) => {
      const { views } = await rig(packJoin(join), 0, syncRig(status).sync);
      await until(() => views.some((v) => v.step === 'preview'));
      expect((views.find((v) => v.step === 'preview') as { lines: string[] }).lines).toEqual(['Join Sync with: Linux PC, Mac (watchlist, progress, favorites)', 'Leaves the current Sync group']);
    });

    it('without Sync on this build a join is refused, as before', async () => {
      const { views, sender } = await rig(packJoin(join));
      await until(() => views.some((v) => v.step === 'failed'));
      await until(() => sender.state.step === 'failed');
      expect(sender.state).toEqual({ step: 'failed', reason: 'unreadable' });
    });

    it('a join that fails says why, and can be tried again', async () => {
      for (const [err, reason] of [[new KeyringUnavailable(), "Sync needs the TV's secure storage"], [new Error('offline'), "Couldn't reach the sbtlTV relay"]] as const) {
        const { session, views } = await rig(packJoin(join), 0, syncRig('off', err).sync);
        await until(() => views.some((v) => v.step === 'preview'));
        await session.accept();
        expect(views.at(-1)).toEqual({ step: 'apply-failed', reason });
      }
    });
  });
});
