// Sync on the TV (spec 2026-12-06 section 8): the shared engine, unchanged, with the lists store (entries are Sync
// records), the TV's settings, the Keystore and the relay. It runs while the app is in front: pull on coming to the
// front, every 10 minutes, shortly after a change; nothing in the background.
import type { SyncRecord, SyncedSettingKey } from '@sbtltv/core';
import { SyncEngine, type EngineDeps, type JoinPayload, type SyncView } from '@sbtltv/mailbox/client/sync-engine';
import { SyncStore, type Sealer, type SyncFiles } from '@sbtltv/mailbox/client/sync-store';
import type { BoxCodec } from '@sbtltv/mailbox/protocol/sync';
import type { Transport } from '@sbtltv/mailbox/client/transport';
import type { ListsStore } from '../lists/types';
import type { SettingsStore, TvSettingValues } from '../settings/types';

export interface TvSync {
  engine: SyncEngine;
  /** A list change made on this TV (later: player, screens): stored, then to Sync when it is newer. */
  change(r: SyncRecord): void;
  /** Screens call this when they open (home, Movies, Series, Favorites) and when details close; the engine waits 5 s. */
  nudge(): void;
  lifecycle(state: 'active' | 'background'): void;
  /** Joining a group starts without this TV's old removals, as a desktop join does (owner 2026-12-09). */
  activateJoin(j: JoinPayload): Promise<void>;
  /** "Add a computer" from the TV; a new group starts without this TV's old removals, as above. */
  joinPayload(): Promise<JoinPayload>;
}
export interface TvSyncDeps {
  files: SyncFiles; sealer: Sealer; lists: ListsStore; settings: Pick<SettingsStore, 'settings' | 'setSettings'>;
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
      let written: SyncRecord[];
      try { written = d.lists.applyIncoming(records); } catch { d.log('Sync: writing the lists failed'); return; }
      engine.confirm(written);
    },
    onSettings: (v) => {
      const ok: TvSettingValues = {};
      if (v.theme === 'dark' || v.theme === 'light') ok.theme = v.theme;
      if (typeof v.autoplayNextEpisode === 'boolean') ok.autoplayNextEpisode = v.autoplayNextEpisode;
      if (Object.keys(ok).length) d.settings.setSettings(ok).catch(() => d.log('Sync: applying settings failed'));
    },
    onSnapshotNeeded: () => engine.record(d.lists.liveRecords()),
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
    lifecycle: (state) => {
      if (state === 'active') engine.start();
      else void engine.flush().catch(() => {}).finally(() => engine.stop());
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
