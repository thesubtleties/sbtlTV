import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { DEFAULTS, LiveSettings, parseSettings, settingsFromEnv } from './settings.js';
import { APP_HEADER, VERSION_HEADER } from '../protocol/version.js';

const hello = (h: Record<string, string>) => createApp({ minVersion: '0.17.0', minTvVersion: '1.0.0' }).app.request('/v1/hello', { headers: h });

describe('per-app version floor', () => {
  it('no app header is desktop, on the desktop floor', async () => {
    expect((await hello({ [VERSION_HEADER]: '0.17.0' })).status).toBe(200);
    expect((await hello({ [VERSION_HEADER]: '0.16.9' })).status).toBe(426);
  });
  it('desktop named explicitly is the same floor', async () => {
    expect((await hello({ [VERSION_HEADER]: '0.17.0', [APP_HEADER]: 'desktop' })).status).toBe(200);
  });
  it('tv has its own floor', async () => {
    expect((await hello({ [VERSION_HEADER]: '1.0.0', [APP_HEADER]: 'tv' })).status).toBe(200);
    expect((await hello({ [VERSION_HEADER]: '0.18.0', [APP_HEADER]: 'tv' })).status).toBe(426);
  });
  it('an unknown app is a bad request', async () => {
    const r = await hello({ [VERSION_HEADER]: '9.9.9', [APP_HEADER]: 'phone' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'bad-request' });
  });
  it('an empty app header is desktop', async () => {
    expect((await hello({ [VERSION_HEADER]: '0.17.0', [APP_HEADER]: '' })).status).toBe(200);
    expect((await hello({ [VERSION_HEADER]: '0.16.9', [APP_HEADER]: '' })).status).toBe(426);
  });
  it('the app name is exact: TV in capitals is unknown', async () => {
    expect((await hello({ [VERSION_HEADER]: '1.0.0', [APP_HEADER]: 'TV' })).status).toBe(400);
  });
  it('the TV floor is 1.0.0 unless configured', () => {
    expect(DEFAULTS.minTvVersion).toBe('1.0.0');
  });
  it('the TV floor follows the live config file', async () => {
    let file = JSON.stringify({ minTvVersion: '1.2.0' }); let t = 0;
    const live = new LiveSettings({}, () => file, () => t, 1000);
    const { app } = createApp({ settings: () => live.get() });
    const tv = async (v: string) => (await app.request('/v1/hello', { headers: { [VERSION_HEADER]: v, [APP_HEADER]: 'tv' } })).status;
    expect([await tv('1.1.9'), await tv('1.2.0')]).toEqual([426, 200]);
    file = JSON.stringify({ minTvVersion: '1.1.0' }); t += 1000;
    expect(await tv('1.1.9')).toBe(200);
  });
  it('minTvVersion is a live knob and an env var', () => {
    expect(parseSettings({ minTvVersion: '1.2.3' })).toEqual({ minTvVersion: '1.2.3' });
    expect(parseSettings({ minTvVersion: 'x' })).toEqual({});
    expect(settingsFromEnv({ MIN_TV_VERSION: '1.0.1' })).toEqual({ minTvVersion: '1.0.1' });
  });
});
