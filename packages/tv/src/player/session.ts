// One session per player (spec 2026-12-10 sections 1-2): what plays, resume, desktop's progress rules, live channel
// walking, errors. Pure TS: no React Native, no Android. Logs name the source and stream id, never a URL.
import { recordKey } from '@sbtltv/core';
import type { ListRecord, LocalPart, LocalProgress } from '../lists/types';
import type { ConnectionGate } from './connections';
import type { PlayerEngine } from './engine';
import { isDone, resumeFrom, resumeSettled, TICK_MS } from './progress';
import type { ErrorKind, PlayerEvent, PlayState, Stats, Track } from './types';

export type Playable =
  | { kind: 'live'; sourceId: string; streamId: string; name: string; url: string }
  | { kind: 'movie'; sourceId: string; streamId: string; name: string; url: string; tmdb: number | null }
  | { kind: 'episode'; sourceId: string; streamId: string; seriesStreamId: string; seriesTmdb: number | null; s: number; e: number; name: string; url: string };
export interface ProgressSink {
  /** Saved progress for a key: a Sync record's (pm:/pe:) or a local-only one (lm:/le:); null when none. */
  saved(key: string): { pos: number; done: boolean } | null;
  save(record: ListRecord, local: LocalPart, push: boolean): void;
  /** A title without a TMDB match: kept on this TV only, never synced (owner 2026-12-11, as desktop). */
  saveLocal(key: string, value: LocalProgress): void;
}
/** What the screen shows of an item: never its URL (it carries the provider login). */
export type ShownItem = Playable extends infer P ? (P extends Playable ? Omit<P, 'url'> : never) : never;
const shown = (p: Playable): ShownItem => { const { url: _url, ...rest } = p; return rest as ShownItem; };
export type SessionError = { kind: ErrorKind | 'start' | 'refused'; status: number };
export interface SessionView { state: PlayState | 'opening'; item: ShownItem | null; posS: number; durS: number | null; tracks: Track[]; stats: Stats | null; firstFrameMs: number | null; error: SessionError | null;
  /** The stream was stopped (Home): play opens it again where it was. */
  stopped: boolean }
export interface SessionDeps {
  engine: PlayerEngine; gate: ConnectionGate; sink: ProgressSink; now(): number;
  /** The 'Allow LAN sources' setting, read at each open (owner 2026-12-11). */
  allowLan(): boolean;
  setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void;
  onView(v: SessionView): void; log(line: string): void;
}
export interface Session {
  readonly playerId: number;
  play(item: Playable, list?: Playable[]): void;
  /** Live: `steps` channels on in the list play() was given (negative = back; wraps around). */
  channel(steps: number): void;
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

/** Where a title's progress goes: a Sync record when it has a TMDB match, else this TV's own entry (lm:/le:, keyed by
 *  the provider's ids as desktop's local rows); live has none. */
type Progress = { sync: ListRecord; local: LocalPart } | { key: string; name: string } | null;
const progressOf = (p: Playable, pos: number, dur: number, done: boolean, at: number): Progress => {
  if (p.kind === 'movie') {
    return p.tmdb !== null ? { sync: { k: 'pm', tmdb: p.tmdb, name: p.name, pos, dur, done, at }, local: { streamId: p.streamId, sourceId: p.sourceId } }
      : { key: `lm:${p.sourceId}:${p.streamId}`, name: p.name };
  }
  if (p.kind === 'episode') {
    return p.seriesTmdb !== null
      ? { sync: { k: 'pe', series: p.seriesTmdb, s: p.s, e: p.e, name: p.name, pos, dur, done, at }, local: { streamId: p.streamId, sourceId: p.sourceId, seriesStreamId: p.seriesStreamId } }
      : { key: `le:${p.sourceId}:${p.seriesStreamId}:${p.s}:${p.e}`, name: p.name };
  }
  return null;
};
const keyOf = (p: Playable): string | null => { const x = progressOf(p, 0, 0, false, 0); return !x ? null : 'sync' in x ? recordKey(x.sync) : x.key; };

export function createSession(d: SessionDeps): Session {
  const id = d.engine.create();
  let item: Playable | null = null; let list: Playable[] = [];
  let v: SessionView = { state: 'idle', item: null, posS: 0, durS: null, tracks: [], stats: null, firstFrameMs: null, error: null, stopped: false };
  let target: number | null = null;     // the resume point (s) until it has landed
  let lastSave = 0;
  let savesBlocked = false;              // the resume lookup failed: this play saves nothing (as desktop)
  let quietRetried = false;
  let startTimer: unknown = null;
  let closed = false;
  const set = (p: Partial<SessionView>) => { v = { ...v, ...p }; d.onView(v); };
  const clearStart = () => { if (startTimer !== null) { d.clearTimeout(startTimer); startTimer = null; } };
  const tag = (p: Playable) => `${p.kind} ${p.sourceId}/${p.streamId}`;

  // A failing save (Sync's worker gone) is logged and never stops what follows (a stop, a pause)
  const save = (push: boolean) => { try { saveNow(push); } catch { d.log('player: progress save failed'); } };
  const saveNow = (push: boolean) => {
    if (!item || savesBlocked || v.durS === null || !(v.durS > 0) || !resumeSettled(v.posS, target)) return;
    const pos = Math.floor(v.posS); const dur = Math.floor(v.durS); const done = isDone(v.posS, v.durS); const at = d.now();
    const x = progressOf(item, pos, dur, done, at);
    if (x && 'sync' in x) d.sink.save(x.sync, x.local, push);
    else if (x) d.sink.saveLocal(x.key, { pos, dur, done, at, name: x.name });
    lastSave = at;
  };

  const open = (p: Playable, startS: number) => {
    clearStart();
    item = p;
    if (!d.gate.take(p.sourceId, id)) { set({ item: shown(p), state: 'error', error: { kind: 'refused', status: 0 } }); d.log(`player: refused, account stream limit (${tag(p)})`); return; }
    target = startS > 0 ? startS : null;
    set({ item: shown(p), state: 'opening', posS: startS, durS: null, tracks: [], stats: null, firstFrameMs: null, error: null, stopped: false });
    d.engine.open(id, p.url, { live: p.kind === 'live', startAtMs: Math.round(startS * 1000), allowLan: d.allowLan() });
    d.log(`player: open ${tag(p)}`);
    startTimer = d.setTimeout(() => { startTimer = null; if (v.firstFrameMs === null && !v.error) fail('start', 0); }, START_TIMEOUT_MS);
  };
  const userOpen = (p: Playable, startS: number) => { quietRetried = false; savesBlocked = false; open(p, startS); };
  const fail = (kind: ErrorKind | 'start', status: number) => {
    clearStart();
    if (item?.kind === 'live' && kind !== 'start' && !quietRetried) { quietRetried = true; d.log(`player: quiet retry (${kind})`); open(item, 0); return; }
    // A stream that didn't start stops loading under the message and frees its connection; OK opens it again
    if (kind === 'start') { d.engine.stop(id); d.gate.free(id); }
    set({ state: 'error', error: { kind, status } }); d.log(`player: error ${kind}${status ? ` ${status}` : ''} (${item ? tag(item) : '-'})`);
  };
  // Events of an earlier open or a stopped stream never arrive here: the engine drops them (media3-engine.ts)
  d.engine.on(id, (e: PlayerEvent) => {
    if (closed || !item) return;
    switch (e.kind) {
      case 'state':
        if (e.state !== v.state) d.log(`player: state ${e.state}`);
        // Live has no end: the provider closing the stream is a stop (one quiet retry, then the message)
        if (e.state === 'ended' && item.kind === 'live') { fail('network', 0); return; }
        set({ state: e.state }); return;
      case 'firstFrame':
        clearStart(); quietRetried = false; d.log(`player: first frame ${e.afterMs} ms`); set({ firstFrameMs: e.afterMs }); return;
      case 'error': fail(e.error, e.status); return;
      case 'time':
        set({ posS: e.posMs / 1000, durS: e.durMs === null ? null : e.durMs / 1000 });
        if (resumeSettled(v.posS, target)) target = null;
        if (v.state === 'playing' && d.now() - lastSave >= TICK_MS) save(false);
        return;
      case 'tracks':
        d.log(`player: tracks ${e.tracks.map((t) => `${t.type}:${t.lang || '-'}:${t.mime}${t.selected ? ':on' : ''}${t.supported ? '' : ':unsupported'}`).join(' ')}`);
        set({ tracks: e.tracks }); return;
      case 'stats': set({ stats: e.stats }); return;
    }
  });

  // Once: Home then Back must not save and stop twice
  const stop = () => { if (v.stopped) return; clearStart(); save(true); d.engine.stop(id); d.gate.free(id); set({ state: 'idle', stopped: true }); };
  return {
    playerId: id,
    // Another title: the one playing is saved first, with push, as on a stop
    play(p, l = []) {
      if (item && !v.stopped) save(true);
      list = l;
      // A failed resume lookup plays from the start and saves nothing for that play (as desktop's progressBlocked)
      let from = 0; let blocked = false;
      const k = p.kind === 'live' ? null : keyOf(p);
      if (k) { try { from = resumeFrom(d.sink.saved(k)); } catch { blocked = true; d.log('player: resume lookup failed'); } }
      userOpen(p, from); savesBlocked = blocked;
    },
    channel(steps) {
      const cur = item;
      if (!cur || cur.kind !== 'live' || list.length === 0) return;
      const i = list.findIndex((x) => x.streamId === cur.streamId && x.sourceId === cur.sourceId);
      const n = list.length;
      userOpen(list[((((i < 0 ? 0 : i) + steps) % n) + n) % n], 0);
    },
    togglePause() { if (v.state === 'playing') this.pause(); else this.resume(); },
    pause() { d.engine.pause(id); save(true); },
    // After a stop (Home) the stream is gone: play opens it again where it was
    resume() { if (v.stopped && item) userOpen(item, item.kind === 'live' ? 0 : v.posS); else d.engine.play(id); },
    seekBy(sec) { const to = Math.max(0, v.posS + sec); d.engine.seek(id, Math.round(to * 1000)); set({ posS: to }); },
    selectTrack(t, i) { d.engine.selectTrack(id, t, i); },
    retry() { if (item) userOpen(item, item.kind === 'live' ? 0 : v.posS); },
    stop,
    close() { if (closed) return; stop(); closed = true; d.engine.release(id); },
    view: () => v,
  };
}
