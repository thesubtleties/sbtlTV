// One session per player (spec 2026-12-10 sections 1-2): what plays, resume, desktop's progress rules, live channel
// walking, errors. Pure TS: no React Native, no Android. Logs name the source and stream id, never a URL.
import type { ListRecord, LocalPart } from '../lists/types';
import type { ConnectionGate } from './connections';
import type { PlayerEngine } from './engine';
import { isDone, resumeFrom, resumeSettled, TICK_MS } from './progress';
import type { ErrorKind, PlayerEvent, PlayState, Stats, Track } from './types';

export type Playable =
  | { kind: 'live'; sourceId: string; streamId: string; name: string; url: string }
  | { kind: 'movie'; sourceId: string; streamId: string; name: string; url: string; tmdb: number | null }
  | { kind: 'episode'; sourceId: string; streamId: string; seriesStreamId: string; seriesTmdb: number | null; s: number; e: number; name: string; url: string };
export interface ProgressSink {
  /** Saved progress for a lists key (pm:<tmdb>, pe:<series>:<s>:<e>), or null. */
  saved(key: string): { pos: number; done: boolean } | null;
  save(record: ListRecord, local: LocalPart, push: boolean): void;
}
export type SessionError = { kind: ErrorKind | 'start' | 'refused'; status: number };
export interface SessionView { state: PlayState | 'opening'; item: Playable | null; posS: number; durS: number | null; tracks: Track[]; stats: Stats | null; firstFrameMs: number | null; error: SessionError | null }
export interface SessionDeps {
  engine: PlayerEngine; gate: ConnectionGate; sink: ProgressSink; now(): number;
  setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void;
  onView(v: SessionView): void; log(line: string): void;
}
export interface Session {
  readonly playerId: number;
  play(item: Playable, list?: Playable[]): void;
  /** Live: the next/previous channel in the list play() was given (wraps around). */
  channel(step: 1 | -1): void;
  togglePause(): void; pause(): void; resume(): void; seekBy(seconds: number): void;
  selectTrack(type: 'audio' | 'text', index: number): void;
  retry(): void;
  /** Saves (with push) from the last reported position, then stops and frees the decoder. */
  stop(): void;
  /** stop() + release the player; the session is finished. */
  close(): void;
  view(): SessionView;
}
/** No first frame by then: "The stream didn't start." */
export const START_TIMEOUT_MS = 20_000;

const keyOf = (p: Playable): string | null =>
  p.kind === 'movie' ? (p.tmdb !== null ? `pm:${p.tmdb}` : null)
  : p.kind === 'episode' ? (p.seriesTmdb !== null ? `pe:${p.seriesTmdb}:${p.s}:${p.e}` : null) : null;

export function createSession(d: SessionDeps): Session {
  const id = d.engine.create();
  let item: Playable | null = null; let list: Playable[] = [];
  let v: SessionView = { state: 'idle', item: null, posS: 0, durS: null, tracks: [], stats: null, firstFrameMs: null, error: null };
  let target: number | null = null;     // the resume point (s) until it has landed
  let lastSave = 0;
  let opens = 0;                        // opens the person made (play, channel, retry), not the quiet live retry
  let awaitingStart = false;            // set by an open, cleared by its first buffering/playing state
  let quietRetried = false;
  let startTimer: unknown = null;
  let closed = false;
  let stopped = false;                  // stop() dropped the stream: play opens it again
  const set = (p: Partial<SessionView>) => { v = { ...v, ...p }; d.onView(v); };
  const clearStart = () => { if (startTimer !== null) { d.clearTimeout(startTimer); startTimer = null; } };
  const tag = (p: Playable) => `${p.kind} ${p.sourceId}/${p.streamId}`;

  const save = (push: boolean) => {
    if (!item || v.durS === null || !(v.durS > 0) || !resumeSettled(v.posS, target)) return;
    const pos = Math.floor(v.posS); const dur = Math.floor(v.durS); const done = isDone(v.posS, v.durS); const at = d.now();
    if (item.kind === 'movie' && item.tmdb !== null) {
      d.sink.save({ k: 'pm', tmdb: item.tmdb, name: item.name, pos, dur, done, at }, { streamId: item.streamId, sourceId: item.sourceId }, push);
    } else if (item.kind === 'episode' && item.seriesTmdb !== null) {
      d.sink.save({ k: 'pe', series: item.seriesTmdb, s: item.s, e: item.e, name: item.name, pos, dur, done, at },
        { streamId: item.streamId, sourceId: item.sourceId, seriesStreamId: item.seriesStreamId }, push);
    }
    lastSave = at;
  };

  const open = (p: Playable, startS: number) => {
    clearStart();
    item = p;
    if (!d.gate.take(p.sourceId, id)) { set({ item: p, state: 'idle', error: { kind: 'refused', status: 0 } }); d.log(`player: refused, account stream limit (${tag(p)})`); return; }
    awaitingStart = true;
    target = startS > 0 ? startS : null;
    set({ item: p, state: 'opening', posS: startS, durS: null, tracks: [], stats: null, firstFrameMs: null, error: null });
    d.engine.open(id, p.url, { live: p.kind === 'live', startAtMs: Math.round(startS * 1000) });
    d.log(`player: open ${tag(p)}`);
    startTimer = d.setTimeout(() => { startTimer = null; if (v.firstFrameMs === null && !v.error) fail('start', 0); }, START_TIMEOUT_MS);
  };
  const userOpen = (p: Playable, startS: number) => { opens++; quietRetried = false; stopped = false; open(p, startS); };
  const fail = (kind: ErrorKind | 'start', status: number) => {
    clearStart();
    if (item?.kind === 'live' && kind !== 'start' && !quietRetried) { quietRetried = true; d.log(`player: quiet retry (${kind})`); open(item, 0); return; }
    set({ state: 'error', error: { kind, status } }); d.log(`player: error ${kind}${status ? ` ${status}` : ''} (${item ? tag(item) : '-'})`);
  };
  // Native events carry only the player id: after a channel change or retry, an error or first frame that arrives
  // before the new open reported any state belongs to the stream it replaced. The first open has no predecessor.
  const stale = () => awaitingStart && opens > 1;
  d.engine.on(id, (e: PlayerEvent) => {
    if (closed || !item) return;
    switch (e.kind) {
      case 'state':
        if (e.state === 'buffering' || e.state === 'playing') awaitingStart = false;
        if (e.state !== v.state) d.log(`player: state ${e.state}`);
        // Live has no end: the provider closing the stream is a stop (one quiet retry, then the message)
        if (e.state === 'ended' && item.kind === 'live' && !stale()) { fail('network', 0); return; }
        set({ state: e.state }); return;
      case 'firstFrame':
        if (stale()) return;
        clearStart(); quietRetried = false; d.log(`player: first frame ${e.afterMs} ms`); set({ firstFrameMs: e.afterMs }); return;
      case 'error': if (stale()) return; fail(e.error, e.status); return;
      case 'time':
        set({ posS: e.posMs / 1000, durS: e.durMs === null ? null : e.durMs / 1000 });
        if (resumeSettled(v.posS, target)) target = null;
        if (v.state === 'playing' && d.now() - lastSave >= TICK_MS) save(false);
        return;
      case 'tracks':
        d.log(`player: tracks ${e.tracks.map((t) => `${t.type}:${t.lang || '-'}:${t.mime ?? ''}${t.selected ? ':on' : ''}${t.supported === false ? ':unsupported' : ''}`).join(' ')}`);
        set({ tracks: e.tracks }); return;
      case 'stats': set({ stats: e.stats }); return;
    }
  });

  const stop = () => { clearStart(); save(true); d.engine.stop(id); d.gate.free(id); stopped = true; set({ state: 'idle' }); };
  return {
    playerId: id,
    play(p, l = []) { list = l; const k = keyOf(p); userOpen(p, p.kind === 'live' || !k ? 0 : resumeFrom(d.sink.saved(k))); },
    channel(step) {
      const cur = item;
      if (!cur || cur.kind !== 'live' || list.length === 0) return;
      const i = list.findIndex((x) => x.streamId === cur.streamId && x.sourceId === cur.sourceId);
      userOpen(list[((i < 0 ? 0 : i) + step + list.length) % list.length], 0);
    },
    togglePause() { if (v.state === 'playing') this.pause(); else this.resume(); },
    pause() { d.engine.pause(id); save(true); },
    // After a stop (Home) the stream is gone: play opens it again where it was
    resume() { if (stopped && item) userOpen(item, item.kind === 'live' ? 0 : v.posS); else d.engine.play(id); },
    seekBy(sec) { const to = Math.max(0, v.posS + sec); d.engine.seek(id, Math.round(to * 1000)); set({ posS: to }); },
    selectTrack(t, i) { d.engine.selectTrack(id, t, i); },
    retry() { if (item) userOpen(item, item.kind === 'live' ? 0 : v.posS); },
    stop,
    close() { if (closed) return; stop(); closed = true; d.engine.release(id); },
    view: () => v,
  };
}
