import { describe, expect, expectTypeOf, it } from 'vitest';
import { DESKTOP_ONLY_SETTING_KEYS, TV_SETTING_KEYS, describeSetup, isSetupSettingKey, isTvSettingKey, validateSetupBody, type SetupSettingValues } from './setup-body';

describe('setup body (shared)', () => {
  it('the TV keeps exactly these (one decision per setting, made in the settings table)', () => {
    expect([...TV_SETTING_KEYS]).toEqual(['theme', 'lastSourceId', 'vodRefreshHours', 'epgRefreshHours', 'movieGenresEnabled', 'seriesGenresEnabled',
      'rpdbBackdropsEnabled', 'channelSortOrder', 'categorySortOrder', 'liveSourceOrder', 'vodSourceOrder', 'sportsMatchupEnabled',
      'guideSearchHideAdult', 'autoplayNextEpisode', 'appearance', 'subtitles']);
  });
  it('tells setting keys and TV keys apart', () => {
    expect([isSetupSettingKey('theme'), isSetupSettingKey('allowLanSources'), isSetupSettingKey('toString')]).toEqual([true, false, false]);
    expect([isTvSettingKey('theme'), isTvSettingKey('guideOpacity'), isTvSettingKey('allowLanSources')]).toEqual([true, false, false]);
  });
  it('validated settings carry their checked types', () => {
    const body = validateSetupBody({ app: 'a', exportedAt: 'b', platform: 'c', includes: [], settings: { theme: 'light', movieGenresEnabled: [28] } });
    expectTypeOf(body.settings).toEqualTypeOf<Partial<SetupSettingValues> | undefined>();
    expect(body.settings).toEqual({ theme: 'light', movieGenresEnabled: [28] });
  });
  it('drops exactly the desktop layout settings', () => {
    expect([...DESKTOP_ONLY_SETTING_KEYS].sort()).toEqual(['categoryBarWidth', 'channelColumnWidth', 'guideMorphEnabled', 'guideOpacity']);
  });
  it('validates and describes a setup', () => {
    const body = validateSetupBody({ app: '0.18.0', exportedAt: 'x', platform: 'linux', includes: ['sources', 'apiKeys'],
      sources: [{ id: 'a1', name: 'Home', type: 'xtream', url: 'http://tv.example:8080', username: 'u', password: 'p', enabled: true }],
      apiKeys: { tmdb: 'k' } });
    expect(describeSetup(body).sources[0]).toEqual({ name: 'Home', type: 'xtream', withLogin: true, fromFile: false, host: 'tv.example' });
    expect(describeSetup(body).apiKeys).toEqual(['TMDB']);
  });
  it('drops unknown settings (allowLanSources never travels) and values this version doesn\'t know; the rest still comes in', () => {
    for (const k of ['allowLanSources', 'toString', '__proto__']) {
      expect(validateSetupBody({ app: 'a', exportedAt: 'b', platform: 'c', includes: [], settings: JSON.parse(`{"${k}": true, "theme": "light"}`) }).settings).toEqual({ theme: 'light' });
    }
    expect(validateSetupBody({ app: 'a', exportedAt: 'b', platform: 'c', includes: [], settings: { channelSortOrder: 'by-mood', theme: 'light' } }).settings).toEqual({ theme: 'light' });
    expect(validateSetupBody({ app: 'a', exportedAt: 'b', platform: 'c', includes: [], settings: { channelSortOrder: 'provider' } }).settings).toEqual({ channelSortOrder: 'provider' });
    expect(() => validateSetupBody({ app: 'a', exportedAt: 'b', platform: 'c', includes: [], settings: 'all' })).toThrow('invalid: settings');
  });
});
