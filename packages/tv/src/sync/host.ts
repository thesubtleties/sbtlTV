// Sync's side of its worker (owner 2026-12-10): one TV Sync (service.ts) and the only writer of the lists file. Messages
// are handled one at a time, in order; requests are answered by tag, failures included (never dropped). Readers on the
// UI side are told when the lists changed. Tested on the host; tvsync-worker.ts only wires it to the worker runtime.
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import { moveEntries } from '../lists/moves';
import type { ListsStore } from '../lists/types';
import type { FromSyncHost, ToSyncHost, TvSyncedSettings } from './host-protocol';
import type { TvSync } from './service';

/** The settings Sync reads and writes (theme, autoplay): the UI side's store is the only writer of its file. */
export interface SettingsLike { settings(): TvSyncedSettings; setSettings(v: TvSyncedSettings): Promise<void> }

export interface SyncHostDeps {
  /** The lists writer (this worker's own connection). */
  lists: ListsStore;
  /** Creates the TV Sync for a relay, over the lists (they report their writes) and the settings it is given. */
  open(base: string, lists: ListsStore, settings: SettingsLike): Promise<TvSync>;
  post(m: FromSyncHost): void;
  now?: () => number;
}

export function createSyncHost(d: SyncHostDeps): { handle(m: ToSyncHost): void; idle(): Promise<void> } {
  let sync: TvSync | null = null;
  let chain: Promise<void> = Promise.resolve();
  // One notice per turn, however many rows a step wrote (a move writes two)
  let noticing = false;
  const changed = () => { if (noticing) return; noticing = true; void Promise.resolve().then(() => { noticing = false; d.post({ t: 'listsChanged' }); }); };
  // Every write to the lists from here on tells the readers
  const lists: ListsStore = {
    ...d.lists,
    local: (r) => { const w = d.lists.local(r); if (w) changed(); return w; },
    applyIncoming: (r) => { const out = d.lists.applyIncoming(r); if (r.length) changed(); return out; },
    forgetRemovals: () => { const n = d.lists.forgetRemovals(); if (n) changed(); return n; },
  };
  let current: TvSyncedSettings = {};
  const settings: SettingsLike = {
    settings: () => current,
    setSettings: async (v) => { current = { ...current, ...v }; d.post({ t: 'applySettings', values: v }); },
  };
  const reply = (tag: number, f: () => Promise<unknown>) => async () => {
    try {
      if (!sync) throw new Error('not started');
      const value = await f();
      d.post(value === undefined ? { t: 'reply', tag, ok: true } : { t: 'reply', tag, ok: true, value });
    } catch (e) {
      d.post({ t: 'reply', tag, ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof KeyringUnavailable && { keyring: true }) });
    }
  };
  const step = (m: ToSyncHost): (() => Promise<void>) => {
    switch (m.t) {
      case 'start': return async () => { if (!sync) sync = await d.open(m.base, lists, settings); };
      case 'settings': return async () => { current = { ...m.values }; };
      case 'lifecycle': return reply(m.tag, async () => {
        if (m.state === 'active') sync!.engine.start();
        else { await sync!.engine.flush().catch(() => {}); sync!.engine.stop(); }
      });
      case 'nudge': return async () => { sync?.nudge(); };
      case 'pull': return reply(m.tag, () => sync!.engine.pull());
      case 'change': return async () => { sync?.change(m.record); };
      case 'join': return reply(m.tag, () => sync!.activateJoin(m.join));
      case 'joinPayload': return reply(m.tag, () => sync!.joinPayload());
      case 'giverSent': return async () => { sync?.engine.giverSent(); };
      case 'abandonPending': return async () => { sync?.engine.abandonPending(); };
      case 'leave': return reply(m.tag, () => sync!.engine.leave());
      case 'moves': return reply(m.tag, async () => {
        const out = moveEntries(lists, m.moves, (d.now ?? Date.now)());
        if (out.length) sync!.engine.record(out);
      });
    }
  };
  return {
    handle(m) {
      const s = step(m);
      chain = chain.then(s).catch((e: unknown) => d.post({ t: 'log', line: `Sync worker: ${m.t} failed (${e instanceof Error ? e.name : 'error'})` }));
    },
    idle: () => chain,
  };
}
