// The TV's settings, sources and secrets (spec 2026-12-06 section 5).
import type { SetupSettingValues, Source, TvSettingKey } from '@sbtltv/core';

export type ApiKeyKind = 'tmdb' | 'posterDb' | 'subdl';
/** Settings a TV keeps (the shared setup table decides which), with their checked types. */
export type TvSettingValues = Partial<Pick<SetupSettingValues, TvSettingKey>>;
/** What the plain file holds about a source: nothing secret (an Xtream server address is not; M3U/EPG addresses are). */
export interface TvSource { id: string; name: string; type: 'xtream' | 'm3u' | 'epg'; enabled: boolean; auto_load_epg?: boolean; server?: string }
/** An Xtream login keeps the server it was given for (`server`): it is only ever used with that address. */
export interface SourceSecrets { url?: string; username?: string; password?: string; epg_url?: string; server?: string }
export interface Secrets { sources: Record<string, SourceSecrets>; apiKeys: Partial<Record<ApiKeyKind, string>> }
export interface SourceInput { id?: string; name: string; type: 'xtream' | 'm3u' | 'epg'; url: string; username?: string; password?: string; epg_url?: string; auto_load_epg?: boolean; enabled?: boolean }
export type SourceChange = Partial<Omit<SourceInput, 'id' | 'type'>>;
export interface StoreFiles { read(path: string): Promise<string | null>; writeAtomic(path: string, text: string): Promise<void> }
/** Seals text so only this device opens it (the Keystore box on the TV). `open` rejects with code ERR_SECRET_LOST
 *  only when the box can never open again; any other rejection may pass on a later try. */
export interface Vault { seal(text: string): Promise<string>; open(sealed: string): Promise<string>; reset(): Promise<void> }
export interface SourceSummary { id: string; name: string; type: TvSource['type']; enabled: boolean; server: string | null; hasLogin: boolean }
export interface StoreSnapshot { sources: TvSource[]; secrets: Secrets; settings: TvSettingValues }
export interface SettingsStore {
  /** The secrets box didn't open (Keystore key gone): logins are to be entered again. */
  readonly secretsLost: boolean;
  /** Complete sources for the data worker; ones that can't sync without their lost address are left out. */
  sources(): Source[];
  /** For screens: no secrets. */
  summaries(): SourceSummary[];
  apiKey(kind: ApiKeyKind): string | undefined;
  settings(): TvSettingValues;
  addSource(input: SourceInput): Promise<string>;
  updateSource(id: string, change: SourceChange): Promise<void>;
  removeSource(id: string): Promise<void>;
  setApiKey(kind: ApiKeyKind, value: string | null): Promise<void>;
  setSettings(values: TvSettingValues): Promise<void>;
  /** A change to everything at once (a received setup), run in the save queue on the current state; one write, one
   *  change event. Returns what `change` returns. */
  update<T>(change: (draft: StoreSnapshot) => T): Promise<T>;
  snapshot(): StoreSnapshot;
  onChange(fn: () => void): () => void;
}
