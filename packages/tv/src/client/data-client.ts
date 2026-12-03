// The UI's only way to the data: one data worker, supervised (spec section 5). Requests are numbered and answered by
// id; events and control replies go to listeners, which stay attached across restarts. Queries wait for the worker's
// 'ready' (before it they fail with a RetryableError). When the worker dies (an error, or its own 'fatal'), what is in
// flight fails once with a RetryableError, listeners hear 'fatal', and a new worker starts after 1 s, 2 s, 4 s ... 30 s
// (reset only once a worker has stayed up a minute) with the last init, the latest sources and settings, and the app's
// foreground state. Three failed starts in a row stop the retries (owner): the next try is when the app is back in front.
import type { DataEvent, DataRequest, DataRequestBody, ReplyForBody } from '@sbtltv/core';
import type { FromData, ToData, TvControl, TvControlReply } from '../worker/protocol';

export interface DataLink { post(m: ToData): void; onMessage(fn: (m: FromData) => void): void; onError(fn: (message: string) => void): void; terminate(): void }
export class RetryableError extends Error { readonly retryable = true }
export interface ClientTimers { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void }
const HEALTHY_AFTER_MS = 60_000;   // a worker up this long after ready resets the backoff
const MAX_FAILED_STARTS = 3;
export interface DataClient {
  query<B extends DataRequestBody>(body: B): Promise<ReplyForBody<B>>;
  subscribe(fn: (ev: DataEvent) => void): () => void;
  onControl(fn: (r: TvControlReply) => void): () => void;
  control(msg: TvControl): void;
  close(): void;
}

const CLOSE_GRACE_MS = 2000;
const realTimers: ClientTimers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export function createDataClient(makeLink: () => DataLink, opts: { timers?: ClientTimers; now?: () => number } = {}): DataClient {
  const timers = opts.timers ?? realTimers;
  const now = opts.now ?? Date.now;
  let nextId = 1;
  let link: DataLink | null = null;
  let down: string | null = null;      // why queries are refused right now (between a death and the next worker)
  let closed = false;
  let restarts = 0;
  let restartTimer: unknown = null;
  let ready = false;          // the current worker said 'ready'
  let readyAt = 0;
  let failedStarts = 0;       // deaths before 'ready', in a row
  let gaveUp = false;
  // What a new worker must be told again.
  let lastInit: Extract<TvControl, { type: 'init' }> | null = null;
  let lastLifecycle: Extract<TvControl, { type: 'lifecycle' }> | null = null;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const events = new Set<(ev: DataEvent) => void>(); const controls = new Set<(r: TvControlReply) => void>();

  // One listener throwing must not keep the others from hearing it.
  const each = <T>(fs: Set<(v: T) => void>, v: T) => { for (const f of [...fs]) { try { f(v); } catch (e) { console.warn(`data client listener failed: ${e instanceof Error ? e.message : String(e)}`); } } };
  const failPending = (why: string) => { for (const p of pending.values()) p.reject(new RetryableError(why)); pending.clear(); };

  function start(): void {
    let mine: DataLink;
    ready = false;
    try { mine = makeLink(); }
    catch (e) { died(`could not start the data worker: ${e instanceof Error ? e.message : String(e)}`, true); return; }
    link = mine; down = null;
    mine.onMessage((m) => {
      if (link !== mine) return;   // a worker we already gave up on
      if (m.t === 'reply') {
        const p = pending.get(m.reply.id); if (!p) return;
        pending.delete(m.reply.id);
        if (m.reply.ok) p.resolve(m.reply.data); else p.reject(new Error(m.reply.error));
        return;
      }
      if (m.t === 'event') { each(events, m.ev); return; }
      if (m.reply.type === 'ready') { ready = true; readyAt = now(); failedStarts = 0; }
      each(controls, m.reply);
      if (m.reply.type === 'fatal') died(m.reply.error, false);
    });
    // react-native-workers reports a handler's throw and lets the worker run on: it is stopped here, so nothing keeps
    // using the file behind a client that moved to a new worker.
    mine.onError((message) => { if (link === mine) died(`data worker stopped: ${message}`, true); });
    if (lastInit) mine.post({ t: 'ctl', msg: lastInit });
    if (lastLifecycle) mine.post({ t: 'ctl', msg: lastLifecycle });
  }

  function died(why: string, tell: boolean): void {
    const dead = link; link = null; down = why;
    const wasReady = ready; ready = false;
    try { dead?.terminate(); } catch { /* already gone */ }
    failPending(why);
    if (tell) each(controls, { type: 'fatal', error: why });
    if (closed) return;
    if (!wasReady) failedStarts++;
    else if (now() - readyAt >= HEALTHY_AFTER_MS) restarts = 0;   // it ran fine for a while: start the backoff over
    if (failedStarts >= MAX_FAILED_STARTS) {
      gaveUp = true; down = 'data worker could not start';
      each(controls, { type: 'fatal', error: `data worker could not start; gave up after ${MAX_FAILED_STARTS} tries (${why}); trying again when the app is back in front` });
      return;
    }
    restarts++;
    const delay = Math.min(30_000, 1000 * 2 ** (restarts - 1));
    restartTimer = timers.setTimeout(() => { restartTimer = null; if (!closed) start(); }, delay);
  }

  start();

  return {
    query: <B extends DataRequestBody>(body: B) => new Promise<ReplyForBody<B>>((resolve, reject) => {
      if (!link || !ready || closed) { reject(new RetryableError(closed ? 'data client closed' : down ?? 'data worker is starting')); return; }
      const id = nextId++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      link.post({ t: 'req', req: { ...body, id } as DataRequest });
    }),
    subscribe: (f) => { events.add(f); return () => { events.delete(f); }; },
    onControl: (f) => { controls.add(f); return () => { controls.delete(f); }; },
    control: (msg) => {
      if (closed) return;
      // Remembered for the next worker: init with the latest sources and settings, and where the app is.
      if (msg.type === 'init') lastInit = msg;
      else if (msg.type === 'sources' && lastInit) lastInit = { ...lastInit, sources: msg.sources };
      else if (msg.type === 'settings' && lastInit) lastInit = { ...lastInit, settings: msg.settings };
      else if (msg.type === 'deleteSource' && lastInit) lastInit = { ...lastInit, sources: lastInit.sources.filter((s) => s.id !== msg.sourceId) };
      else if (msg.type === 'lifecycle') lastLifecycle = msg;
      link?.post({ t: 'ctl', msg });
      // Gave up after failed starts: the app coming back to the front is the next try.
      if (msg.type === 'lifecycle' && msg.state === 'active' && gaveUp && !link) { gaveUp = false; failedStarts = 0; restarts = 0; start(); }
    },
    close: () => {
      if (closed) return;
      closed = true;
      if (restartTimer !== null) { timers.clearTimeout(restartTimer); restartTimer = null; }
      failPending('data client closed');
      const l = link; link = null;
      if (l) {
        // A normal stop: the worker closes its connections and job workers; terminated if it doesn't go by itself.
        l.post({ t: 'ctl', msg: { type: 'shutdown' } });
        timers.setTimeout(() => { try { l.terminate(); } catch { /* already gone */ } }, CLOSE_GRACE_MS);
      }
    },
  };
}
