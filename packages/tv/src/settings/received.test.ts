import { describe, expect, it } from 'vitest';
import { validateSetupBody } from '@sbtltv/core';
import { openSettingsStore, type StoreFiles, type Vault } from './store';
import { applyReceived, planReceived, previewLines } from './received';

const mem = (): StoreFiles => { const m = new Map<string, string>(); return { read: async (p) => m.get(p) ?? null, writeAtomic: async (p, t) => { m.set(p, t); } }; };
const vault: Vault = { seal: async (t) => t, open: async (t) => t, reset: async () => {} };
const store = () => openSettingsStore({ files: mem(), vault, dir: '/d', newId: () => 'n1' });
const body = (o: object) => validateSetupBody({ app: '0.18.0', exportedAt: 'x', platform: 'linux', includes: [], ...o });
const home = { id: 'a1', name: 'Home', type: 'xtream', url: 'http://tv.example:8080', username: 'u', password: 'p', enabled: true };

describe('a received setup', () => {
  it('adds sources with logins, keys and TV settings; ignores layout and lists', async () => {
    const s = await store();
    const b = body({ includes: ['sources', 'logins', 'apiKeys', 'settings', 'favorites'], sources: [home], apiKeys: { tmdb: 't', subdl: 's' },
      settings: { theme: 'light', guideOpacity: 0.5, epgRefreshHours: 12 }, lists: { favorites: [1, 2] } });
    const p = await applyReceived(s, b);
    expect(p.sources).toEqual([{ name: 'Home', type: 'xtream', host: 'tv.example', action: 'add', login: 'included' }]);
    expect(p.layoutIgnored).toBe(true);
    expect(p.lists.favorites).toBe(2);
    expect(s.sources()[0]).toMatchObject({ id: 'a1', password: 'p' });
    expect([s.apiKey('tmdb'), s.apiKey('subdl')]).toEqual(['t', 's']);
    expect(s.settings()).toEqual({ theme: 'light', epgRefreshHours: 12 });
  });

  it('same server, no password: keeps the stored one', async () => {
    const s = await store(); await applyReceived(s, body({ sources: [home] }));
    const p = await applyReceived(s, body({ sources: [{ ...home, password: undefined, name: 'Home 2' }] }));
    expect(p.sources[0]).toMatchObject({ action: 'replace', login: 'kept' });
    expect(s.sources()[0]).toMatchObject({ name: 'Home 2', password: 'p' });
  });

  it('different server, no password: never reuses the old password', async () => {
    const s = await store(); await applyReceived(s, body({ sources: [home] }));
    const p = await applyReceived(s, body({ sources: [{ ...home, password: undefined, url: 'http://other.example' }] }));
    expect(p.sources[0].login).toBe('needs-password');
    expect(s.sources()[0].password).toBeUndefined();
    expect(s.sources()[0].url).toBe('http://other.example');
  });

  it('after a crash left the login of another server, the same address sent without a password needs it', async () => {
    const files = mem();
    await files.writeAtomic('/d/tv-settings.json', JSON.stringify({ version: 1, sources: [{ id: 'a1', name: 'Home', type: 'xtream', enabled: true, server: 'http://tv.example:8080' }], settings: {} }));
    await files.writeAtomic('/d/secrets.bin', JSON.stringify({ sources: { a1: { server: 'http://other.example', username: 'u', password: 'pOther' } }, apiKeys: {} }));
    const s = await openSettingsStore({ files, vault, dir: '/d', newId: () => 'n1' });
    const p = await applyReceived(s, body({ sources: [{ ...home, password: undefined }] }));
    expect(p.sources[0].login).toBe('needs-password');
    expect(s.sources()[0].password).toBeUndefined();
  });

  it('an M3U with its own guide address keeps it', async () => {
    const s = await store();
    await applyReceived(s, body({ sources: [{ id: 'm1', name: 'L', type: 'm3u', url: 'http://m.example/x', epg_url: 'http://e.example/x.xml', enabled: true }] }));
    expect(s.sources()[0]).toMatchObject({ url: 'http://m.example/x', epg_url: 'http://e.example/x.xml' });
  });

  it('skips file playlists and leaves what was not sent', async () => {
    const s = await store();
    await s.addSource({ id: 'keep', name: 'Mine', type: 'm3u', url: 'http://m.example/x' }); await s.setApiKey('tmdb', 'mine');
    const p = await applyReceived(s, body({ sources: [{ id: 'f1', name: 'File', type: 'm3u', url: 'imported:list.m3u', enabled: true, playlist: '#EXTM3U' }] }));
    expect(p.sources[0]).toMatchObject({ action: 'skip', reason: 'from-file' });
    expect(s.summaries().map((x) => x.id)).toEqual(['keep']);
    expect(s.apiKey('tmdb')).toBe('mine');
  });

  it('a change saved while the setup is applied is kept (apply runs in the save queue)', async () => {
    let slow = true;
    const files = mem();
    const s = await openSettingsStore({ files, vault: { seal: async (t) => { if (slow) { slow = false; await new Promise((r) => setTimeout(r, 30)); } return t; }, open: async (t) => t, reset: async () => {} }, dir: '/d', newId: () => 'n1' });
    await Promise.all([s.addSource({ id: 'mine', name: 'Mine', type: 'm3u', url: 'http://m.example/x' }), applyReceived(s, body({ sources: [home] }))]);
    expect(s.summaries().map((x) => x.id).sort()).toEqual(['a1', 'mine']);
  });

  it('the preview is what apply does', async () => {
    const s = await store(); const b = body({ sources: [home], apiKeys: { tmdb: 't' }, settings: { theme: 'light' }, lists: { watchlist: [1] } });
    const planned = planReceived(b, s.snapshot());
    expect(await applyReceived(s, b)).toEqual(planned);
    expect(previewLines(planned)).toEqual(['Adds Home (Xtream, tv.example) with its login', 'API keys: TMDB', 'Settings: 1 received', 'Not on TV yet: watchlist (1)']);
  });
});
