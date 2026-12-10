import { describe, expect, it } from 'vitest';
import { AddressNeedsPassword, openSettingsStore, type StoreFiles, type Vault } from './store';

function memFiles() {
  const m = new Map<string, string>(); const writes: string[] = [];
  const files: StoreFiles = { read: async (p) => m.get(p) ?? null, writeAtomic: async (p, t) => { writes.push(p); m.set(p, t); } };
  return { m, files, writes };
}
// A stand-in for the Keystore box: anything not sealed by it doesn't open.
// Like the native box: a box it can't open is lost (code ERR_SECRET_LOST); `busy` makes the next open fail for another reason.
function fakeVault() {
  const v = { resets: 0, busy: false, seal: async (t: string) => `S:${t}`, reset: async () => { v.resets++; },
    open: async (s: string) => { if (v.busy) { v.busy = false; throw new Error('keystore not ready'); } if (!s.startsWith('S:')) throw Object.assign(new Error('lost'), { code: 'ERR_SECRET_LOST' }); return s.slice(2); } };
  return v;
}
let n = 0; const newId = () => `id${++n}`;
const open = async (f = memFiles(), vault: Vault = fakeVault()) => ({ s: await openSettingsStore({ files: f.files, vault, dir: '/d', newId }), f, vault });
const xtream = { name: 'Home', type: 'xtream' as const, url: 'http://tv.example:8080', username: 'u', password: 'p' };

describe('settings store', () => {
  it('keeps logins and provider addresses out of the plain file; the data worker gets complete sources', async () => {
    const { s, f } = await open();
    const id = await s.addSource(xtream);
    await s.addSource({ name: 'List', type: 'm3u', url: 'http://m.example/get.php?username=a&password=b' });
    const plain = f.m.get('/d/tv-settings.json')!;
    expect(plain).not.toMatch(/"u"|"p"|username=a|m\.example/);
    expect(s.sources().find((x) => x.id === id)).toMatchObject({ url: 'http://tv.example:8080', username: 'u', password: 'p', enabled: true });
    expect(s.sources().find((x) => x.type === 'm3u')!.url).toBe('http://m.example/get.php?username=a&password=b');
  });

  it('survives a reopen', async () => {
    const { s, f, vault } = await open();
    await s.addSource(xtream); await s.setApiKey('tmdb', 'k1'); await s.setSettings({ theme: 'dark' });
    const again = await openSettingsStore({ files: f.files, vault, dir: '/d', newId });
    expect(again.sources()).toHaveLength(1);
    expect(again.apiKey('tmdb')).toBe('k1');
    expect(again.settings()).toEqual({ theme: 'dark' });
  });

  it('a new Xtream server address needs the password again', async () => {
    const { s } = await open(); const id = await s.addSource(xtream);
    await expect(s.updateSource(id, { url: 'http://other.example' })).rejects.toBeInstanceOf(AddressNeedsPassword);
    expect(s.sources()[0].url).toBe('http://tv.example:8080');
    await s.updateSource(id, { url: 'http://new.example', password: 'p2' });
    expect(s.sources()[0]).toMatchObject({ url: 'http://new.example', password: 'p2' });
    await s.updateSource(id, { name: 'Renamed' });
    expect(s.summaries()[0].name).toBe('Renamed');
  });

  it('secrets lost: settings kept, the key reset, no crash; M3U without its address is not sent', async () => {
    const f = memFiles(); const { s } = await open(f);
    await s.addSource(xtream); await s.addSource({ name: 'L', type: 'm3u', url: 'http://m.example/x' }); await s.setSettings({ theme: 'light' });
    f.m.set('/d/secrets.bin', 'garbage');
    const vault = fakeVault(); const again = await openSettingsStore({ files: f.files, vault, dir: '/d', newId });
    expect(again.secretsLost).toBe(true);
    expect(vault.resets).toBe(1);
    expect(again.settings()).toEqual({ theme: 'light' });
    expect(again.summaries().map((x) => x.hasLogin)).toEqual([false, false]);
    expect(again.sources().map((x) => x.type)).toEqual(['xtream']);
    expect(again.sources()[0].password).toBeUndefined();
    expect(f.m.get('/d/secrets.bin')!.startsWith('S:')).toBe(true);   // a fresh box under the new key
  });

  it('a Keystore error that is not a lost key keeps everything: the open fails and works on the next try', async () => {
    const f = memFiles(); const { s } = await open(f); await s.addSource(xtream); await s.setApiKey('tmdb', 'k');
    const box = f.m.get('/d/secrets.bin');
    const vault = fakeVault(); vault.busy = true;
    await expect(openSettingsStore({ files: f.files, vault, dir: '/d', newId })).rejects.toThrow('keystore not ready');
    expect(vault.resets).toBe(0);
    expect(f.m.get('/d/secrets.bin')).toBe(box);
    const again = await openSettingsStore({ files: f.files, vault, dir: '/d', newId });
    expect([again.secretsLost, again.apiKey('tmdb'), again.sources()[0].password]).toEqual([false, 'k', 'p']);
  });

  it('orphan secrets are pruned on open', async () => {
    const f = memFiles(); const { s } = await open(f); await s.addSource(xtream);
    const id = s.summaries()[0].id;
    f.m.set('/d/secrets.bin', 'S:' + JSON.stringify({ sources: { ghost: { password: 'x' }, [id]: { username: 'u', password: 'p' } }, apiKeys: {} }));
    const again = await openSettingsStore({ files: f.files, vault: fakeVault(), dir: '/d', newId });
    expect(Object.keys(again.snapshot().secrets.sources)).toEqual([id]);
  });

  it('writes the secrets before the plain file', async () => {
    const { s, f } = await open(); f.writes.length = 0; await s.addSource(xtream);
    expect(f.writes).toEqual(['/d/secrets.bin', '/d/tv-settings.json']);
  });

  it('a crash after the secrets but before the plain file never sends a new password to the old server', async () => {
    const f = memFiles(); const { s } = await open(f); const id = await s.addSource(xtream);
    const before = f.m.get('/d/tv-settings.json')!;
    await s.updateSource(id, { url: 'http://new.example', password: 'pNew' });
    f.m.set('/d/tv-settings.json', before);   // the plain file's write never landed
    const again = await openSettingsStore({ files: f.files, vault: fakeVault(), dir: '/d', newId });
    expect(again.sources()[0].url).toBe('http://tv.example:8080');
    expect(again.sources()[0].password).toBeUndefined();
    expect(again.summaries()[0].hasLogin).toBe(false);
  });

  it('a login saved before logins carried their server still works with the server saved beside it', async () => {
    const f = memFiles();
    f.m.set('/d/tv-settings.json', JSON.stringify({ version: 1, sources: [{ id: 'a1', name: 'Home', type: 'xtream', enabled: true, server: 'http://tv.example' }], settings: {} }));
    f.m.set('/d/secrets.bin', 'S:' + JSON.stringify({ sources: { a1: { username: 'u', password: 'p' } }, apiKeys: {} }));
    const s = await openSettingsStore({ files: f.files, vault: fakeVault(), dir: '/d', newId });
    expect(s.sources()[0]).toMatchObject({ url: 'http://tv.example', username: 'u', password: 'p' });
  });

  it('an empty secrets file counts as lost, not as "no secrets"', async () => {
    const f = memFiles(); const { s } = await open(f); await s.addSource(xtream);
    f.m.set('/d/secrets.bin', '');
    const again = await openSettingsStore({ files: f.files, vault: fakeVault(), dir: '/d', newId });
    expect(again.secretsLost).toBe(true);
  });

  it('overlapping changes are saved in order: what is on disk is what is in memory', async () => {
    const f = memFiles(); let slow = true;
    const vault: Vault = { ...fakeVault(), seal: async (t: string) => { if (slow) { slow = false; await new Promise((r) => setTimeout(r, 30)); } return `S:${t}`; } };
    const { s } = await open(f, vault);
    await Promise.all([s.addSource({ ...xtream, id: 'a1' }), s.addSource({ ...xtream, id: 'b2', name: 'Two' })]);
    const again = await openSettingsStore({ files: f.files, vault: fakeVault(), dir: '/d', newId });
    expect(again.summaries().map((x) => x.id).sort()).toEqual(['a1', 'b2']);
    expect(again.sources().map((x) => x.password)).toEqual(['p', 'p']);
  });

  it('a failed save changes nothing: memory stays as it was and nobody is told', async () => {
    const f = memFiles(); let fail = false;
    const vault: Vault = { ...fakeVault(), seal: async (t: string) => { if (fail) throw new Error('keystore busy'); return `S:${t}`; } };
    const { s } = await open(f, vault); await s.addSource({ ...xtream, id: 'a1' });
    let told = 0; s.onChange(() => told++);
    fail = true;
    await expect(s.update((d) => { d.sources = []; d.secrets = { sources: {}, apiKeys: {} }; })).rejects.toThrow('keystore busy');
    await expect(s.setApiKey('tmdb', 'k')).rejects.toThrow();
    expect(s.summaries().map((x) => x.id)).toEqual(['a1']);
    expect(s.apiKey('tmdb')).toBeUndefined();
    expect(told).toBe(0);
  });

  it('refuses bad input and settings a TV does not keep', async () => {
    const { s } = await open();
    await expect(s.addSource({ ...xtream, url: 'ftp://x' })).rejects.toThrow();
    await expect(s.addSource({ ...xtream, password: '' })).rejects.toThrow();
    await expect(s.addSource({ ...xtream, name: '' })).rejects.toThrow();
    // @ts-expect-error not a theme: the type refuses it, and so does the store at runtime
    await expect(s.setSettings({ theme: 'purple' })).rejects.toThrow('invalid: settings.theme');
    // @ts-expect-error a desktop layout setting: not a TV setting
    await expect(s.setSettings({ guideOpacity: 0.5 })).rejects.toThrow('invalid: settings.guideOpacity');
    expect(s.summaries()).toEqual([]);
  });

  it('small rules: unknown source, key removal and length, guide address, unreadable plain file, a throwing listener', async () => {
    const f = memFiles(); const { s } = await open(f);
    await expect(s.removeSource('nope')).rejects.toThrow();
    await s.setApiKey('tmdb', 'k'); await s.setApiKey('tmdb', null); expect(s.apiKey('tmdb')).toBeUndefined();
    await s.setApiKey('tmdb', 'k'); await s.setApiKey('tmdb', ''); expect(s.apiKey('tmdb')).toBeUndefined();
    await expect(s.setApiKey('tmdb', 'x'.repeat(501))).rejects.toThrow();
    await expect(s.addSource({ ...xtream, epg_url: 'ftp://g' })).rejects.toThrow('invalid: epg_url');
    const m3u = await s.addSource({ name: 'L', type: 'm3u', url: 'http://m.example/a' });
    await s.updateSource(m3u, { url: 'http://m.example/b' });   // M3U addresses carry their own login: no password rule
    expect(s.sources().find((x) => x.id === m3u)!.url).toBe('http://m.example/b');
    let second = 0; s.onChange(() => { throw new Error('boom'); }); s.onChange(() => second++);
    await s.setSettings({ theme: 'dark' }); expect(second).toBe(1);
    f.m.set('/d/tv-settings.json', '{not json');
    const again = await openSettingsStore({ files: f.files, vault: fakeVault(), dir: '/d', newId });
    expect(again.summaries()).toEqual([]);
  });

  it('tells listeners after each change', async () => {
    const { s } = await open(); let calls = 0; s.onChange(() => calls++);
    const id = await s.addSource(xtream); await s.removeSource(id);
    expect(calls).toBe(2);
  });
});
