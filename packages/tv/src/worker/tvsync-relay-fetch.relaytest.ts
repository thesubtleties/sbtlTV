// The worker's relay fetch against the real relay app: a Node stand-in plays the native relayRequest (Relay.kt).
import { describe, expect, it } from 'vitest';
import { createApp } from '@sbtltv/mailbox/server/app';
import { Transport } from '@sbtltv/mailbox/client/transport';
import { SyncClient } from '@sbtltv/mailbox/client/sync';
import { deriveGroup, newDeviceId } from '@sbtltv/mailbox/protocol/sync';
import { randomBytes } from 'node:crypto';
import { makeRelayFetch } from './tvsync-relay-fetch';

function nativeOver(app: { fetch(r: Request): Response | Promise<Response> }, seen: string[]) {
  return {
    async relayRequest(method: string, url: string, headersJson: string, body: string, _max: number, origin: string) {
      if (!url.startsWith(`${origin}/`)) throw new Error('not the relay');
      seen.push(`${method} ${new URL(url).pathname}`);
      const res = await app.fetch(new Request(url, { method, headers: JSON.parse(headersJson) as Record<string, string>, body: body || undefined }));
      const headers: Record<string, string> = {}; res.headers.forEach((v, k) => { headers[k] = v; });
      return { status: res.status, headersJson: JSON.stringify(headers), text: await res.text() };
    },
  };
}

describe('the worker relay fetch', () => {
  it('carries a whole Sync exchange (proof of work included) through the native request', async () => {
    const { app } = createApp({ powBits: 2, minVersion: '0.17.0', minTvVersion: '1.0.0' });
    const seen: string[] = [];
    const g = deriveGroup(randomBytes(32)); const d = newDeviceId();
    const t = new Transport({ base: 'http://relay', version: '1.0.0', app: 'tv', auth: g.accessToken, fetch: makeRelayFetch(nativeOver(app, seen), 'http://relay') });
    const c = new SyncClient(t, g.groupId);
    // Random bytes stand in for a sealed box (the relay refuses data that doesn't look sealed)
    const raw = randomBytes(16384); raw[0] = 0; const sealed = raw.toString('base64');
    expect(await c.push(d, sealed)).toBe(1);
    const l = await c.list(0);
    expect(l && !l.moved && l.boxes[0].sealed).toBe(sealed);
    expect(seen.some((s) => s.startsWith('PUT /v1/groups/'))).toBe(true);
  });

  it('an aborted request rejects without calling across', async () => {
    let calls = 0;
    const f = makeRelayFetch({ relayRequest: async () => { calls++; return { status: 200, headersJson: '{}', text: '' }; } }, 'http://relay');
    const a = new AbortController(); a.abort();
    await expect(f(new Request('http://relay/x', { signal: a.signal }))).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it('DELETE sends no body; the reply cap is room for the biggest list reply', async () => {
    const seen: { body: string; max: number }[] = [];
    const f = makeRelayFetch({ relayRequest: async (_m, _u, _h, body, max) => { seen.push({ body, max }); return { status: 204, headersJson: '{}', text: '' }; } }, 'http://relay');
    await f(new Request('http://relay/x', { method: 'DELETE', body: 'nope' }));
    expect(seen[0].body).toBe('');
    expect(seen[0].max).toBeGreaterThanOrEqual(Math.ceil((10 * 1024 * 1024 * 4) / 3));
  });
});
