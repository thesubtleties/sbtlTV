// The UI's only way to the data: one data worker behind a link. Requests are numbered and answered by id; events and
// control replies go to listeners. C2 = happy path: if the worker dies, what is in flight fails with a RetryableError
// and so does everything after (C3 adds the supervisor that restarts it and re-subscribes on ready).
import type { DataEvent, DataRequest, DataRequestBody, ReplyForBody } from '@sbtltv/core';
import type { FromData, ToData, TvControl, TvControlReply } from '../worker/protocol';

export interface DataLink { post(m: ToData): void; onMessage(fn: (m: FromData) => void): void; onError(fn: (message: string) => void): void; terminate(): void }
export class RetryableError extends Error { readonly retryable = true }
export interface DataClient {
  query<B extends DataRequestBody>(body: B): Promise<ReplyForBody<B>>;
  subscribe(fn: (ev: DataEvent) => void): () => void;
  onControl(fn: (r: TvControlReply) => void): () => void;
  control(msg: TvControl): void;
  close(): void;
}

export function createDataClient(link: DataLink): DataClient {
  let nextId = 1; let dead: string | null = null;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const events = new Set<(ev: DataEvent) => void>(); const controls = new Set<(r: TvControlReply) => void>();
  const failAll = (why: string) => { dead ??= why; for (const p of pending.values()) p.reject(new RetryableError(why)); pending.clear(); };
  // One listener throwing must not keep the others from hearing it.
  const each = <T>(fs: Set<(v: T) => void>, v: T) => { for (const f of [...fs]) { try { f(v); } catch (e) { console.warn(`data client listener failed: ${e instanceof Error ? e.message : String(e)}`); } } };
  link.onMessage((m) => {
    if (m.t === 'reply') {
      const p = pending.get(m.reply.id); if (!p) return;
      pending.delete(m.reply.id);
      if (m.reply.ok) p.resolve(m.reply.data); else p.reject(new Error(m.reply.error));
      return;
    }
    if (m.t === 'event') { each(events, m.ev); return; }
    each(controls, m.reply);
  });
  // A worker error leaves the worker running (react-native-workers reports a handler's throw and carries on): it is
  // stopped here so nothing keeps using the file behind a client that gave up, and control listeners hear 'fatal' at
  // once instead of waiting out their timeouts.
  link.onError((message) => {
    if (dead) return;
    const why = `data worker stopped: ${message}`;
    try { link.terminate(); } catch { /* already gone */ }
    failAll(why);
    each(controls, { type: 'fatal', error: why });
  });
  return {
    query: <B extends DataRequestBody>(body: B) => new Promise<ReplyForBody<B>>((resolve, reject) => {
      if (dead) { reject(new RetryableError(dead)); return; }
      const id = nextId++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      link.post({ t: 'req', req: { ...body, id } as DataRequest });
    }),
    subscribe: (f) => { events.add(f); return () => { events.delete(f); }; },
    onControl: (f) => { controls.add(f); return () => { controls.delete(f); }; },
    control: (msg) => { if (!dead) link.post({ t: 'ctl', msg }); },
    close: () => { link.terminate(); failAll('data client closed'); },
  };
}
