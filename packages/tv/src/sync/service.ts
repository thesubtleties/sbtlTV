// Sync on the TV (spec 2026-12-06 section 8): the shared engine, unchanged, with the lists store (entries are Sync
// records), the TV's settings, the Keystore and the relay. It runs while the app is in front: pull on coming to the
// front, every 10 minutes, shortly after a change; nothing in the background.
import type { SyncRecord, SyncedSettingKey } from '@sbtltv/core';
import { SyncEngine, type EngineDeps, type JoinPayload, type SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { SyncStore, type Sealer, type SyncFiles } from '@sbtltv/mailbox/client/sync-store';
import type { BoxCodec } from '@sbtltv/mailbox/protocol/sync';
import type { Transport } from '@sbtltv/mailbox/client/transport';
import type { ListRecord, ListsStore } from '../lists/types';
import type { SettingsStore, TvSettingValues } from '../settings/types';

export interface TvSync {
  engine: SyncEngine;
  /** A list change made on this TV (later: player, screens): stored, then to Sync when it is newer. */
  change(r: ListRecord): void;
  /** Screens call this when they open (home, Movies, Series, Favorites) and when details close; the engine waits 5 s. */
  nudge(): void;
  /** Front: Sync starts (pulls, sends its snapshot). Background: its changes go out, its timers stop, its file is
   *  written; resolves after that, so the worker can end. */
  lifecycle(state: 'active' | 'background'): Promise<void>;
  /** Joining a group starts without this TV's old removals, as a desktop join does (owner 2026-12-09). */
  activateJoin(j: JoinPayload): Promise<void>;
  /** "Add a computer" from the TV; a new group starts without this TV's old removals, as above. */
  joinPayload(): Promise<JoinPayload>;
}
export interface TvSyncDeps {
  /** The sync file; idle() resolves once every queued write landed (the TV's native file: tv-files.ts). */
  files: SyncFiles & { idle?(): Promise<void> }; sealer: Sealer; lists: ListsStore; settings: Pick<SettingsStore, 'settings' | 'setSettings'>;
  transport: (auth: string) => Transport; log: (m: string) => void; onView: (v: SyncView) => void;
  timers?: boolean; now?: () => number;
  /** How boxes are sealed and opened (the TV's is native: native-box.ts) */
  box?: BoxCodec;
  /** Tests: a stand-in engine. */
  makeEngine?: (deps: EngineDeps) => SyncEngine;
}

/** The TV's name in a group (renaming comes with the settings screens); the engine numbers a second one "TV 2". */
const NAME = 'TV';

export function createTvSync(d: TvSyncDeps): TvSync {
  const deps: EngineDeps = {
    store: new SyncStore(d.files, d.sealer), transport: d.transport, defaultName: NAME, log: d.log,
    // Confirmed only once written: a failed write gets them again on the next pull
    onApply: (records) => {
      let written: ListRecord[];
      // The engine hands settings to onSettings, never here; the filter only narrows the type
      try { written = d.lists.applyIncoming(records.filter((r): r is ListRecord => r.k !== 'set')); } catch { d.log('Sync: writing the lists failed'); return; }
      engine.confirm(written);
    },
    onSettings: (v) => {
      const ok: TvSettingValues = {};
      if (v.theme === 'dark' || v.theme === 'light') ok.theme = v.theme;
      if (typeof v.autoplayNextEpisode === 'boolean') ok.autoplayNextEpisode = v.autoplayNextEpisode;
      if (Object.keys(ok).length) d.settings.setSettings(ok).catch(() => d.log('Sync: applying settings failed'));
    },
    // Every entry of this TV, its removals too: a removal the sync file missed (a kill) goes out again; newest wins makes
    // repeats harmless. On a join or a new group the old removals were forgotten first, so then it's live entries only.
    onSnapshotNeeded: () => engine.record(d.lists.records()),
    currentSettings: () => {
      const s = d.settings.settings();
      const out: Partial<Record<SyncedSettingKey, unknown>> = {};
      if (s.theme !== undefined) out.theme = s.theme;
      if (s.autoplayNextEpisode !== undefined) out.autoplayNextEpisode = s.autoplayNextEpisode;
      return out;
    },
    onChange: d.onView, timers: d.timers, now: d.now, ...(d.box && { box: d.box }),
  };
  const engine = (d.makeEngine ?? ((x) => new SyncEngine(x)))(deps);
  const fresh = () => !['active', 'pending'].includes(engine.view().status);

  return {
    engine,
    change: (r) => { if (d.lists.local(r)) engine.record([r]); },
    nudge: () => engine.nudge(),
    async lifecycle(state) {
      if (state === 'active') { engine.start(); return; }
      await engine.flush().catch(() => {});
      engine.stop();
      await d.files.idle?.();
    },
    activateJoin: async (j) => { d.lists.forgetRemovals(); await engine.activateJoin(j, NAME); },
    joinPayload: async () => {
      const starting = fresh();
      const p = await engine.joinPayload();
      if (starting) d.lists.forgetRemovals();
      return p;
    },
  };
}
