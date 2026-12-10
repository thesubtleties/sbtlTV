// Sync's own worker (owner 2026-12-10): the shared engine, the Keystore, the native box and relay request, and the only
// writer of the lists file, off the UI thread (a 20k-record join held the UI ~7 s there). Logic lives in
// sync/host.ts (tested on the host); this file only wires it to react-native-workers.
import './prelude';   // must stay first
import './tvsync-prelude';   // must stay second: Buffer and the fetch classes, before the relay code loads
import { Transport } from '@sbtltv/mailbox/client/transport';
import { TV_VERSION } from '../app-version';
import { openListsStore } from '../lists/store';
import { native } from '../native/sbtl-native';
import { openOpDb } from '../platform/db';
import { makeNativePow } from '../receive/pow';
import { createSyncHost } from '../sync/host';
import type { FromSyncHost, ToSyncHost } from '../sync/host-protocol';
import { nativeBoxCodec } from '../sync/native-box';
import { createTvSync } from '../sync/service';
import { keystoreSealer, openTvSyncFiles } from '../sync/tv-files';
import { makeRelayFetch } from './tvsync-relay-fetch';

declare const self: { onmessage: ((e: { data: ToSyncHost }) => void) | null; postMessage(v: FromSyncHost): void };

const doc = native.dirs().document;
const post = (m: FromSyncHost) => self.postMessage(m);
const log = (line: string) => post({ t: 'log', line });
const lists = openListsStore(openOpDb(`${doc}/lists.sqlite`, { readOnly: false, busyTimeoutMs: 2000 }));
lists.prune(Date.now());

const host = createSyncHost({
  lists, post,
  async open(base, watched, settings) {
    const files = await openTvSyncFiles(`${doc}/sync-state.json`, {
      async read(p) { if (!native.exists(p)) return null; let t = ''; for await (const c of native.readText(p, 65536)) t += c; return t; },
      writeAtomic: (p, t) => native.writeAtomic(p, t), remove: (p) => (native.exists(p) ? native.removeAsync(p) : Promise.resolve()), rename: (a, b) => native.rename(a, b),
    }, log);
    const pow = makeNativePow(native);
    const fetch = makeRelayFetch(native, base);
    return createTvSync({
      files, sealer: keystoreSealer(native), box: nativeBoxCodec(native), lists: watched, settings, log, onView: (view) => post({ t: 'view', view }),
      transport: (auth) => new Transport({ base, version: TV_VERSION, app: 'tv', fetch, auth, solvePow: pow }),
    });
  },
});
self.onmessage = (e) => host.handle(e.data);
