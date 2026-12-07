import { describe, expect, it } from 'vitest';
import { DESKTOP_ONLY_SETTING_KEYS, SETUP_SETTING_KEYS, TV_SETTING_KEYS, describeSetup, validateSetupBody } from './setup-body';

describe('setup body (shared)', () => {
  it('every travelling setting is either kept by the TV or dropped as desktop-only, never both', () => {
    const kept = new Set<string>(TV_SETTING_KEYS); const dropped = new Set<string>(DESKTOP_ONLY_SETTING_KEYS);
    for (const k of SETUP_SETTING_KEYS) expect(kept.has(k) !== dropped.has(k), k).toBe(true);
    expect(kept.size + dropped.size).toBe(SETUP_SETTING_KEYS.length);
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
  it('refuses unknown settings', () => {
    expect(() => validateSetupBody({ app: 'a', exportedAt: 'b', platform: 'c', includes: [], settings: { allowLanSources: true } })).toThrow('invalid: settings.allowLanSources');
  });
});
