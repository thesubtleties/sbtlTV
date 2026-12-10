import { describe, expect, it } from 'vitest';
import { validateSetupBody, type Source } from '@sbtltv/core';
import { buildTvSetup, type SetupSourceStore } from './body';

const xtream: Source = { id: 'a1', name: 'Home', type: 'xtream', url: 'http://tv.example', username: 'u', password: 'p', enabled: true, epg_url: 'http://g.example/x.xml' };
const m3u: Source = { id: 'b2', name: 'List', type: 'm3u', url: 'http://m.example/get.php?username=x&password=y', enabled: false, auto_load_epg: true };
const store = (keys: Record<string, string> = { tmdb: 't', subdl: 's' }): SetupSourceStore => ({
  sources: () => [xtream, m3u], apiKey: (k) => keys[k], settings: () => ({ theme: 'light', autoplayNextEpisode: false }),
});

describe("the TV's setup, as a desktop receives it", () => {
  it('sources without logins: Xtream loses username and password; an M3U address stays as it is (as desktop)', () => {
    const b = buildTvSetup(store(), ['sources'], 'now');
    expect(b.includes).toEqual(['sources']);
    expect(b.sources).toEqual([
      { id: 'a1', name: 'Home', type: 'xtream', url: 'http://tv.example', epg_url: 'http://g.example/x.xml', enabled: true },
      { id: 'b2', name: 'List', type: 'm3u', url: 'http://m.example/get.php?username=x&password=y', auto_load_epg: true, enabled: false },
    ]);
  });

  it('with logins they travel, and the body says so', () => {
    const b = buildTvSetup(store(), ['sources', 'logins'], 'now');
    expect(b.includes).toEqual(['sources', 'logins']);
    expect(b.sources![0]).toMatchObject({ username: 'u', password: 'p' });
  });

  it('keys and settings only when picked; the body is a valid setup from the TV', () => {
    const b = buildTvSetup(store(), ['apiKeys', 'settings'], '2026-12-10T00:00:00.000Z');
    expect(b).toEqual(validateSetupBody(b));
    expect(b).toMatchObject({ platform: 'tv', exportedAt: '2026-12-10T00:00:00.000Z', includes: ['settings', 'apiKeys'], apiKeys: { tmdb: 't', subdl: 's' }, settings: { theme: 'light', autoplayNextEpisode: false } });
    expect(b.sources).toBeUndefined();
  });

  it('nothing to send: refused (nothing picked, or picked parts that are empty)', () => {
    expect(() => buildTvSetup(store(), [], 'now')).toThrow('invalid: nothing picked');
    expect(() => buildTvSetup({ ...store({}), sources: () => [] }, ['sources', 'apiKeys'], 'now')).toThrow('invalid: nothing picked');
  });
  it('"logins" is listed only when a login actually travels', () => {
    const m3uOnly = { ...store(), sources: () => [m3u] };
    expect(buildTvSetup(m3uOnly, ['sources', 'logins'], 'now').includes).toEqual(['sources']);
  });
});
