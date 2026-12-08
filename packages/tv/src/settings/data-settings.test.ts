import { describe, expect, it } from 'vitest';
import type { Source } from '@sbtltv/core';
import { connectStore, dataSettingsFrom } from './data-settings';
import type { TvSettingValues } from './types';

describe('the data worker gets the store', () => {
  it('stored refresh hours, else the defaults; LAN sources stay off', () => {
    expect(dataSettingsFrom({})).toEqual({ epgRefreshHours: 6, vodRefreshHours: 24, allowLanSources: false, debugLoggingEnabled: true });
    expect(dataSettingsFrom({ epgRefreshHours: 12, vodRefreshHours: 48 })).toMatchObject({ epgRefreshHours: 12, vodRefreshHours: 48 });
  });
  it('sources and settings go to the data worker on every change, until disconnected', () => {
    const sent: unknown[] = []; let fire = () => {}; let off = false;
    const src = [{ id: 'a', name: 'A', type: 'm3u', url: 'http://x', enabled: true }] as Source[];
    const store = { sources: () => src, settings: (): TvSettingValues => ({ epgRefreshHours: 3 }), onChange: (f: () => void) => { fire = f; return () => { off = true; }; } };
    const stop = connectStore({ control: (m) => sent.push(m) }, store);
    fire();
    expect(sent).toEqual([{ type: 'sources', sources: src }, { type: 'settings', settings: dataSettingsFrom({ epgRefreshHours: 3 }) }]);
    stop();
    expect(off).toBe(true);
  });
});
