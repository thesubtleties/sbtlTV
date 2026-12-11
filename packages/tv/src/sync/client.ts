// The UI side of Sync's worker (owner 2026-12-10): starts the worker on first use (relay, this TV's synced settings, and
// Sync itself when the app is in front), sends requests and answers them by tag, passes on views, list changes and
// settings. In the background Sync stops, then the worker ends; something given to it there (a last change) is still
// written and sent, then it ends again. A worker that ends, for any reason, fails what was waiting on it.
import type { TmdbMove } from '@sbtltv/core';
import type { ListRecord, LocalPart, LocalProgress } from '../lists/types';
import type { JoinPayload, SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { KeyringUnavailable } from '@sbtltv/mailbox/client/sync-store';
import type { TvSettingValues } from '../settings/types';
import { pickSynced, type FromSyncHost, type ToSyncHost } from './host-protocol';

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
  /** local: what only this TV knows (kept, never synced); push false: into the lists only, Sync isn't told yet. */
  change(r: ListRecord, opts?: { local?: LocalPart; push?: boolean }): void;
  /** Progress of a title without a TMDB match: kept on this TV only, never synced. */
  localProgress(key: string, value: LocalProgress): void;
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

type Untagged<M> = M extends { tag: number } ? Omit<M, 'tag'> : never;

export function createSyncClient(d: SyncClientDeps): TvSyncClient {
  type Waiter = { resolve(v: unknown): void; reject(e: Error): void };
  /** One worker: its link, what waits on it, how much work it was given (lifecycle steps aside), its stop in flight. */
  type Gen = { link: SyncLink; waiting: Map<number, Waiter>; work: number; stopping: Promise<void> | null };
  let current: Gen | null = null;
  /** Where the app wants Sync: in front it runs; in the background a worker only finishes what it was given. */
  let front = true;
  let closed = false;
  let last: SyncView | null = null;
  let tag = 0;

  const end = (g: Gen) => {
    if (current === g) current = null;
    g.link.terminate();
    for (const w of g.waiting.values()) w.reject(new Error('Sync worker stopped'));
    g.waiting.clear();
  };
  const onMessage = (g: Gen) => (m: FromSyncHost) => {
    if (m.t === 'view') { last = m.view; d.onView(m.view); }
    else if (m.t === 'log') d.log(m.line);
    else if (m.t === 'listsChanged') d.onListsChanged();
    else if (m.t === 'applySettings') d.settings.setSettings(m.values).catch(() => d.log('Sync: applying settings failed'));
    else if (m.t === 'reply') {
      const w = g.waiting.get(m.tag);
      if (!w) return;
      g.waiting.delete(m.tag);
      if (m.ok) w.resolve(m.value);
      else w.reject(m.keyring ? new KeyringUnavailable() : new Error(m.error));
    }
  };
  const post = (g: Gen, m: ToSyncHost) => { if (m.t !== 'lifecycle') g.work++; g.link.post(m); };
  const askOn = <T>(g: Gen, m: Untagged<ToSyncHost>): Promise<T> => new Promise<T>((resolve, reject) => {
    const t = ++tag;
    g.waiting.set(t, { resolve: resolve as (v: unknown) => void, reject });
    post(g, { ...m, tag: t } as ToSyncHost);
  });
  const ensure = (): Gen => {
    if (closed) throw new Error('Sync client closed');
    if (current) return current;
    const g: Gen = { link: null as unknown as SyncLink, waiting: new Map(), work: 0, stopping: null };
    // An error from the worker ends it (a worker that kept running beside a new one would be a second engine)
    g.link = d.spawn(onMessage(g), () => { if (current === g) d.log('Sync worker stopped'); end(g); });
    current = g;
    post(g, { t: 'start', base: d.base });
    post(g, { t: 'settings', values: pickSynced(d.settings.settings()) });
    if (front) askOn<void>(g, { t: 'lifecycle', state: 'active' }).catch((e: unknown) => d.log(`Sync: starting failed (${e instanceof Error ? e.name : 'error'})`));
    return g;
  };
  /**
   * In the background: Sync stops (its changes go out, its file is written), then the worker ends, unless the app came
   * back meanwhile or the worker was given more since; then it is asked again.
   */
  const stop = (g: Gen): Promise<void> => (g.stopping ??= (async () => {
    try {
      for (;;) {
        const at = g.work;
        try { await askOn<void>(g, { t: 'lifecycle', state: 'background' }); } catch { return; }
        if (front || current !== g) return;
        if (g.work === at) { end(g); return; }
      }
    } finally { g.stopping = null; }
  })());
  const after = (g: Gen) => { if (!front) void stop(g); };
  const send = (m: ToSyncHost) => { if (closed) return; const g = ensure(); post(g, m); after(g); };
  const ask = <T>(m: Untagged<ToSyncHost>): Promise<T> => {
    let g: Gen;
    try { g = ensure(); } catch (e) { return Promise.reject(e); }
    const p = askOn<T>(g, m);
    after(g);
    return p;
  };
  const offSettings = d.settings.onChange(() => { if (current) post(current, { t: 'settings', values: pickSynced(d.settings.settings()) }); });

  return {
    view: () => last,
    localProgress: (key, value) => send({ t: 'localProgress', key, value }),
    change: (record, opts) => send({ t: 'change', record, ...(opts?.local && { local: opts.local }), ...(opts?.push === false && { push: false }) }),
    nudge: () => { if (front) send({ t: 'nudge' }); },
    pull: () => ask<void>({ t: 'pull' }),
    activateJoin: (join) => ask<void>({ t: 'join', join }),
    joinPayload: () => ask<JoinPayload>({ t: 'joinPayload' }),
    giverSent: () => send({ t: 'giverSent' }),
    abandonPending: () => send({ t: 'abandonPending' }),
    leave: () => ask<void>({ t: 'leave' }),
    moves: (moves) => ask<void>({ t: 'moves', moves }),
    async lifecycle(state) {
      if (closed) return;
      if (state === 'active') {
        front = true;
        if (!current) { ensure(); return; }   // a new worker starts Sync itself
        await askOn<void>(current, { t: 'lifecycle', state: 'active' });
        return;
      }
      front = false;
      if (current) await stop(current);
    },
    close() { closed = true; offSettings(); if (current) end(current); },
  };
}
