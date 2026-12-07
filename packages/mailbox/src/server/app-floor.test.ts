import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { parseSettings, settingsFromEnv } from './settings.js';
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
  it('minTvVersion is a live knob and an env var', () => {
    expect(parseSettings({ minTvVersion: '1.2.3' })).toEqual({ minTvVersion: '1.2.3' });
    expect(parseSettings({ minTvVersion: 'x' })).toEqual({});
    expect(settingsFromEnv({ MIN_TV_VERSION: '1.0.1' })).toEqual({ minTvVersion: '1.0.1' });
  });
});
