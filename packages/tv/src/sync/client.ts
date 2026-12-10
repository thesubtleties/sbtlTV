// The UI side of Sync's worker (owner 2026-12-10): starts the worker on first use (relay, then this TV's synced
// settings), sends requests and answers them by tag, passes on views, list changes and settings. In the background Sync
// stops, then the worker closes; back in front a new one starts. A worker that dies fails what was waiting, and the next
// use starts another.
import type { SyncRecord, TmdbMove } from '@sbtltv/core';
import type { JoinPayload, SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import type { TvSettingValues } from '../settings/types';
import type { FromSyncHost, ToSyncHost, TvSyncedSettings } from './host-protocol';

export interface SyncLink { post(m: ToSyncHost): void; terminate(): void }
export type Spawn = (onMessage: (m: FromSyncHost) => void, onExit: (why: string) => void) => SyncLink;

export interface SyncClientDeps {
  spawn: Spawn; base: string; log: (m: string) => void;
  onView: (v: SyncView) => void; onListsChanged: () => void;
  settings: { settings(): TvSettingValues; setSettings(v: TvSettingValues): Promise<void>; onChange(fn: () => void): () => void };
}
export interface TvSyncClient {
  /** The latest view from the worker (null until it sent one). */
  view(): SyncView | null;
  change(r: SyncRecord): void;
  nudge(): void;
  pull(): Promise<void>;
  activateJoin(j: JoinPayload): Promise<void>;
  joinPayload(): Promise<JoinPayload>;
  giverSent(): void;
  abandonPending(): void;
  leave(): Promise<void>;
  moves(m: TmdbMove[]): Promise<void>;
  lifecycle(state: 'active' | 'background'): Promise<void>;
  close(): void;
}

const synced = (s: TvSettingValues): TvSyncedSettings => ({
  ...(s.theme !== undefined && { theme: s.theme }), ...(s.autoplayNextEpisode !== undefined && { autoplayNextEpisode: s.autoplayNextEpisode }),
});
type Body<M> = M extends { tag: number } ? Omit<M, 'tag'> : never;

export function createSyncClient(d: SyncClientDeps): TvSyncClient {
  let link: SyncLink | null = null;
  let last: SyncView | null = null;
  let tag = 0;
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

  const onMessage = (m: FromSyncHost) => {
    if (m.t === 'view') { last = m.view; d.onView(m.view); }
    else if (m.t === 'log') d.log(m.line);
    else if (m.t === 'listsChanged') d.onListsChanged();
    else if (m.t === 'applySettings') d.settings.setSettings(m.values).catch(() => d.log('Sync: applying settings failed'));
    else if (m.t === 'reply') {
      const w = waiting.get(m.tag);
      if (!w) return;
      waiting.delete(m.tag);
      if (m.ok) w.resolve(m.value);
      else w.reject(m.keyring ? new KeyringUnavailable() : new Error(m.error));
    }
  };
  const ensure = (): SyncLink => {
    if (link) return link;
    const mine: SyncLink = d.spawn(onMessage, (why) => {
      if (link !== mine) return;
      link = null;
      d.log(`Sync worker stopped (${why})`);
      for (const w of waiting.values()) w.reject(new Error('Sync worker stopped'));
      waiting.clear();
    });
    link = mine;
    mine.post({ t: 'start', base: d.base });
    mine.post({ t: 'settings', values: synced(d.settings.settings()) });
    return mine;
  };
  const send = (m: ToSyncHost) => ensure().post(m);
  const ask = <T>(m: Body<ToSyncHost>): Promise<T> => new Promise<T>((resolve, reject) => {
    const l = ensure();
    const t = ++tag;
    waiting.set(t, { resolve: resolve as (v: unknown) => void, reject });
    l.post({ ...m, tag: t } as ToSyncHost);
  });
  const offSettings = d.settings.onChange(() => { link?.post({ t: 'settings', values: synced(d.settings.settings()) }); });

  return {
    view: () => last,
    change: (record) => send({ t: 'change', record }),
    nudge: () => send({ t: 'nudge' }),
    pull: () => ask<void>({ t: 'pull' }),
    activateJoin: (join) => ask<void>({ t: 'join', join }),
    joinPayload: () => ask<JoinPayload>({ t: 'joinPayload' }),
    giverSent: () => send({ t: 'giverSent' }),
    abandonPending: () => send({ t: 'abandonPending' }),
    leave: () => ask<void>({ t: 'leave' }),
    moves: (moves) => ask<void>({ t: 'moves', moves }),
    async lifecycle(state) {
      if (state === 'active') { await ask<void>({ t: 'lifecycle', state }); return; }
      if (!link) return;
      const l = link;
      try { await ask<void>({ t: 'lifecycle', state }); } catch { /* stopping anyway */ }
      if (link === l) { link = null; l.terminate(); }
    },
    close() { offSettings(); link?.terminate(); link = null; },
  };
}
