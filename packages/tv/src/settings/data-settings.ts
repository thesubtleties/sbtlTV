// The store, as the data worker sees it: sources (with logins) and its settings, sent again on every change.
import type { DataSettings } from '@sbtltv/core';
import type { DataClient } from '../client/data-client';
import type { SettingsStore, TvSettingValues } from './types';

// debugLoggingEnabled stays as the debug build had it until the TV has a log setting.
const DEFAULTS: DataSettings = { epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: true };

export function dataSettingsFrom(v: TvSettingValues): DataSettings {
  return { ...DEFAULTS, epgRefreshHours: v.epgRefreshHours ?? DEFAULTS.epgRefreshHours, vodRefreshHours: v.vodRefreshHours ?? DEFAULTS.vodRefreshHours };
}

export function connectStore(client: Pick<DataClient, 'control'>, store: Pick<SettingsStore, 'sources' | 'settings' | 'onChange'>): () => void {
  return store.onChange(() => {
    client.control({ type: 'sources', sources: store.sources() });
    client.control({ type: 'settings', settings: dataSettingsFrom(store.settings()) });
  });
}
