// Sync's side of its worker (owner 2026-12-10): one TV Sync (service.ts) and the only writer of the lists file. Messages
// are handled one at a time, in order; requests are answered by tag, failures included (never dropped). Readers on the
// UI side are told when the lists changed. Tested on the host; tvsync-worker.ts only wires it to the worker runtime.
import { recordKey } from '@sbtltv/core';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import { moveEntries } from '../lists/moves';
import type { ListsStore } from '../lists/types';
import type { FromSyncHost, SettingsLike, ToSyncHost, TvSyncedSettings } from './host-protocol';
export type { SettingsLike };
import type { TvSync } from './service';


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
    applyIncoming: (r) => { const before = d.lists.writeCount(); const out = d.lists.applyIncoming(r); if (d.lists.writeCount() > before) changed(); return out; },
    forgetRemovals: () => { const n = d.lists.forgetRemovals(); if (n) changed(); return n; },
  };
  let current: TvSyncedSettings = {};
  const settings: SettingsLike = {
    settings: () => current,
    setSettings: async (v) => { current = { ...current, ...v }; d.post({ t: 'applySettings', values: v }); },
  };
  let base: string | null = null;
  /** Sync, opened on the first need after 'start'; a failed open is tried again with the next message. */
  const ready = async (): Promise<TvSync | null> => {
    if (!sync && base !== null) {
      try { sync = await d.open(base, lists, settings); }
      catch (e) { d.post({ t: 'log', line: `Sync worker: start failed (${e instanceof Error ? e.name : 'error'})` }); }
    }
    return sync;
  };
  const reply = (tag: number, f: (s: TvSync) => Promise<unknown>) => async () => {
    try {
      const s = await ready();
      if (!s) throw new Error('not started');
      const value = await f(s);
      d.post(value === undefined ? { t: 'reply', tag, ok: true } : { t: 'reply', tag, ok: true, value });
    } catch (e) {
      d.post({ t: 'reply', tag, ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof KeyringUnavailable && { keyring: true }) });
    }
  };
  const step = (m: ToSyncHost): (() => Promise<void>) => {
    switch (m.t) {
      case 'start': return async () => { base ??= m.base; await ready(); };
      case 'settings': return async () => { current = { ...m.values }; };
      case 'lifecycle': return reply(m.tag, (s) => s.lifecycle(m.state));
      case 'nudge': return async () => { (await ready())?.nudge(); };
      case 'pull': return reply(m.tag, (s) => s.engine.pull());
      // Without Sync (not started, or its start failing) a change is still kept: the next snapshot sends it
      // push false (the player's 15 s ticks, as desktop's sync:false): kept in the lists only; the next pushed save, or
      // the next start's snapshot, carries it. The local part (the player's stream ids) is kept with the entry.
      case 'change': return async () => {
        const s = m.push === false ? null : await ready();
        // One write: a progress entry never lands without the stream ids TMDB moves carry it by (review 7); Sync hears
        // of it only once that write is in, so other computers are never ahead of this TV's own lists (review F6)
        const wrote = lists.atomically(() => {
          const w = lists.local(m.record);
          if (m.local) { lists.setLocal(recordKey(m.record), m.local); changed(); }
          return w;
        });
        if (wrote && s) s.engine.record([m.record]);
      };
      case 'localProgress': return async () => { if (lists.saveLocalProgress(m.key, m.value)) changed(); };
      case 'join': return reply(m.tag, (s) => s.activateJoin(m.join));
      case 'joinPayload': return reply(m.tag, (s) => s.joinPayload());
      case 'giverSent': return async () => { (await ready())?.engine.giverSent(); };
      case 'abandonPending': return async () => { (await ready())?.engine.abandonPending(); };
      case 'leave': return reply(m.tag, (s) => s.engine.leave());
      case 'moves': return reply(m.tag, async (s) => {
        const out = moveEntries(lists, m.moves, (d.now ?? Date.now)());
        if (out.length) s.engine.record(out);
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
