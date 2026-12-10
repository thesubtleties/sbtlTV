// packages/mailbox/src/client/sync.test.ts
import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BOX_PAD, REKEY_BYTES, deriveGroup, newDeviceId } from '../protocol/index.js';
import { createApp } from '../server/app.js';
import { MailboxError, Transport } from './transport.js';
import { SyncClient } from './sync.js';

function client(app: ReturnType<typeof createApp>['app'], K: Buffer) {
  const g = deriveGroup(K);
  const t = new Transport({ base: 'http://x', version: '0.17.0', bits: 4, auth: g.accessToken, fetch: async (req) => app.fetch(req) });
  return { sync: new SyncClient(t, g.groupId), g };
}

/** Random bytes stand in for a sealed box (padded to 16 KB steps like the app's) */
const box = () => { const b = randomBytes(BOX_PAD); b[0] = 0; return b.toString('base64'); };   // no archive signature starts with 0; boxes travel as base64

describe('SyncClient', () => {
  it('push, list since, leave', async () => {
    const { app } = createApp({ powBits: 4 });
    const { sync } = client(app, randomBytes(32));
    const a = newDeviceId();
    expect(await sync.list(0)).toBeNull();
    const boxA = box();
    expect(await sync.push(a, boxA)).toBe(1);
    const l = await sync.list(0);
    expect(l && !l.moved && l.boxes[0].sealed === boxA).toBe(true);
    await sync.leave(a);
    expect(await sync.list(0)).toBeNull();
  });

  it('rekey and fetch; a removed computer gets null; late pushes say moved', async () => {
    const { app } = createApp({ powBits: 4 });
    const { sync } = client(app, randomBytes(32));
    const a = newDeviceId(), b = newDeviceId();
    await sync.push(a, box()); await sync.push(b, box());
    const proof = randomBytes(32);
    await sync.rekey(new Map([[a, { sealed: randomBytes(REKEY_BYTES), ackHash: createHash('sha256').update(proof).digest() }]]));
    expect(await sync.list(0)).toEqual({ moved: true, waiting: 1 });
    expect(await sync.fetchRekey(a)).not.toBeNull();
    expect(await sync.list(0)).toEqual({ moved: true, waiting: 1 });   // fetching isn't picking up
    await sync.ackRekey(a, proof);
    expect(await sync.list(0)).toEqual({ moved: true, waiting: 0 });
    expect(await sync.fetchRekey(b)).toBeNull();
    await expect(sync.push(b, box())).rejects.toMatchObject({ code: 'moved' });
  });

  it('reads the database id', async () => {
    const { app } = createApp({ powBits: 4 });
    const { sync } = client(app, randomBytes(32));
    expect(await sync.epoch()).toMatch(/^[0-9a-f]{32}$/);
  });

  it('a wrong key is denied', async () => {
    const { app } = createApp({ powBits: 4 });
    const one = client(app, randomBytes(32));
    await one.sync.push(newDeviceId(), box());
    const t = new Transport({ base: 'http://x', version: '0.17.0', bits: 4, auth: deriveGroup(randomBytes(32)).accessToken, fetch: async (req) => app.fetch(req) });
    await expect(new SyncClient(t, one.g.groupId).list(0)).rejects.toBeInstanceOf(MailboxError);
  });
  it('a box that is not standard base64 is refused (the codec gets only well-formed text)', async () => {
    const t = new Transport({ base: 'http://x', version: '0.17.0', fetch: async () => new Response(JSON.stringify({ seq: 1, epoch: 'e'.repeat(32), computers: [], boxes: [{ id: 'a'.repeat(32), seq: 1, sealed: 'a-b_' }] }), { status: 200 }) });
    await expect(new SyncClient(t, 'g'.repeat(32)).list(0)).rejects.toMatchObject({ code: 'bad-request' });
  });
});
