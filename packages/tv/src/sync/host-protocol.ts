// Messages between the UI and Sync's worker (spec 2026-12-06 section 8; owner 2026-12-10: Sync in its own worker).
// Requests that answer carry a tag; the worker replies in order.
import type { TmdbMove } from '@sbtltv/core';
import type { ListRecord, LocalPart, LocalProgress } from '../lists/types';
import type { JoinPayload, SyncView } from '@sbtltv/mailbox/client/sync-engine';
import type { TvSettingValues } from '../settings/types';

/** The TV settings Sync carries (desktop's synced settings the TV keeps). */
export type TvSyncedSettings = Pick<TvSettingValues, 'theme' | 'autoplayNextEpisode'>;
export const pickSynced = (s: TvSettingValues): TvSyncedSettings => ({
  ...(s.theme !== undefined && { theme: s.theme }),
  ...(s.autoplayNextEpisode !== undefined && { autoplayNextEpisode: s.autoplayNextEpisode }),
});
/** Where Sync reads and writes them; on the TV the UI side's settings store is the only writer of its file. */
export interface SettingsLike { settings(): TvSyncedSettings; setSettings(v: TvSyncedSettings): Promise<void> }

export type ToSyncHost =
  | { t: 'start'; base: string }
  | { t: 'lifecycle'; tag: number; state: 'active' | 'background' }
  | { t: 'nudge' }
  | { t: 'pull'; tag: number }
  // local: what only this TV knows (the player's stream ids); push false: kept in the lists only (the player's 15 s ticks)
  | { t: 'change'; record: ListRecord; local?: LocalPart; push?: boolean }
  // A title without a TMDB match: progress kept on this TV only, never synced (owner 2026-12-11)
  | { t: 'localProgress'; key: string; value: LocalProgress }
  | { t: 'join'; tag: number; join: JoinPayload }
  | { t: 'joinPayload'; tag: number }
  | { t: 'giverSent' }
  | { t: 'abandonPending' }
  | { t: 'leave'; tag: number }
  | { t: 'moves'; tag: number; moves: TmdbMove[] }
  /** This TV's synced settings now (theme, autoplay); sent at start and whenever they change on the UI side */
  | { t: 'settings'; values: TvSyncedSettings };

export type FromSyncHost =
  | { t: 'view'; view: SyncView }
  | { t: 'log'; line: string }
  | { t: 'reply'; tag: number; ok: true; value?: unknown }
  /** keyring: the Keystore could not seal or open Sync's key (screens say so instead of "offline") */
  | { t: 'reply'; tag: number; ok: false; error: string; keyring?: boolean }
  /** The worker wrote the lists: readers refresh */
  | { t: 'listsChanged' }
  /** Settings from Sync for the UI side's settings store (the only writer of that file) */
  | { t: 'applySettings'; values: TvSyncedSettings };
