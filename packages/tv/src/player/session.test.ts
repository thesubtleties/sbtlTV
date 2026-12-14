import { describe, expect, it } from 'vitest';
import { fakeEngine } from './fake-engine';
import { createConnectionGate } from './connections';
import { createSession, START_TIMEOUT_MS, type Playable, type ProgressSink } from './session';
import type { ListRecord, LocalPart, LocalProgress } from '../lists/types';

function rig(saved: Record<string, { pos: number; done: boolean }> = {}, limit: number | null = null, savedThrows = false, allowLan = false) {
  const engine = fakeEngine(); let t = 1_000_000;
  const timers: { at: number; f: () => void; h: number }[] = []; let h = 0;
  const saves: { r: ListRecord; local: LocalPart; push: boolean }[] = []; const logs: string[] = [];
  const localSaves: { key: string; value: LocalProgress }[] = [];
  const sink: ProgressSink = {
    saved: (k) => { if (savedThrows) throw new Error('busy'); return saved[k] ?? null; },
    save: (r, local, push) => { saves.push({ r, local, push }); },
    saveLocal: (key, value) => { localSaves.push({ key, value }); },
  };
  const gate = createConnectionGate(() => limit);
  const s = createSession({ engine, gate, sink, allowLan: () => allowLan, now: () => t,
    setTimeout: (f, ms) => { timers.push({ at: t + ms, f, h: ++h }); return h; },
    clearTimeout: (x) => { const i = timers.findIndex((y) => y.h === x); if (i >= 0) timers.splice(i, 1); },
    onView: () => {}, log: (l) => { logs.push(l); } });
  const advance = (ms: number) => { t += ms; for (const x of timers.filter((y) => y.at <= t)) { timers.splice(timers.indexOf(x), 1); x.f(); } };
  return { s, engine, saves, localSaves, gate, logs, advance, id: s.playerId };
}
const movie = (tmdb: number | null = 603): Playable => ({ kind: 'movie', sourceId: 'src1', streamId: '77', name: 'The Matrix', url: 'http://h/movie/u/p/77.mkv', tmdb });
const live = (n: number): Playable => ({ kind: 'live', sourceId: 'src1', streamId: String(n), name: `Ch ${n}`, url: `http://h/live/u/p/${n}.ts` });

describe('a movie', () => {
  it('resumes from saved progress; saves nothing until the resume lands, then every 15 s locally', () => {
    const { s, engine, saves, id } = rig({ 'pm:603': { pos: 600, done: false } });
    s.play(movie());
    expect(engine.calls).toContain(`open ${id} live=false at=600000`);
    engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 3_000, durMs: 6_000_000 });   // slow start: position still near 0
    expect(saves).toEqual([]);
    engine.emit(id, { kind: 'time', posMs: 601_000, durMs: 6_000_000 });
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ push: false, r: { k: 'pm', tmdb: 603, pos: 601, dur: 6000, done: false }, local: { streamId: '77', sourceId: 'src1' } });
  });
  it('ticks are 15 s apart; pause saves at once with push', () => {
    const { s, engine, saves, advance, id } = rig();
    s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'firstFrame', afterMs: 700 });
    engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 });
    advance(5_000); engine.emit(id, { kind: 'time', posMs: 35_000, durMs: 100_000 });
    expect(saves).toHaveLength(1);
    advance(15_000); engine.emit(id, { kind: 'time', posMs: 50_000, durMs: 100_000 });
    expect(saves).toHaveLength(2);
    s.pause(); expect(saves.at(-1)).toMatchObject({ push: true, r: { pos: 50 } }); expect(engine.calls.at(-1)).toBe(`pause ${id}`);
  });
  it('done at 90%', () => {
    const { s, engine, saves, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 90_000, durMs: 100_000 }); expect(saves[0].r).toMatchObject({ done: true });
  });
  it('a done title starts from 0 (Review Focus 4)', () => {
    const { s, engine, id } = rig({ 'pm:603': { pos: 950, done: true } }); s.play(movie());
    expect(engine.calls).toContain(`open ${id} live=false at=0`);
  });
  it('no TMDB match: progress kept on this TV only, by provider identity, and resumed from there (owner O1)', () => {
    const { s, engine, saves, localSaves, id } = rig({ 'lm:src1:77': { pos: 300, done: false } });
    s.play(movie(null)); expect(engine.calls).toContain(`open ${id} live=false at=300000`);
    engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'time', posMs: 310_000, durMs: 1_000_000 }); s.stop();
    expect(saves).toEqual([]);
    expect(localSaves.at(-1)).toEqual({ key: 'lm:src1:77', value: { pos: 310, dur: 1000, done: false, at: 1_000_000, name: 'The Matrix' } });
  });
  it('an episode without a series TMDB match: keyed by source, series and episode', () => {
    const { s, engine, localSaves, id } = rig();
    s.play({ kind: 'episode', sourceId: 'src1', streamId: '9001', seriesStreamId: '55', seriesTmdb: null, s: 2, e: 3, name: 'X S2 E3', url: 'http://h/series/u/p/9001.mkv' });
    engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 });
    expect(localSaves[0].key).toBe('le:src1:55:2:3');
  });
  it('an episode saves under its series and keeps the series stream id', () => {
    const { s, engine, saves, id } = rig();
    s.play({ kind: 'episode', sourceId: 'src1', streamId: '9001', seriesStreamId: '55', seriesTmdb: 1399, s: 2, e: 3, name: 'GoT S2E3', url: 'http://h/series/u/p/9001.mkv' });
    engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 });
    expect(saves[0]).toMatchObject({ r: { k: 'pe', series: 1399, s: 2, e: 3, pos: 30 }, local: { streamId: '9001', sourceId: 'src1', seriesStreamId: '55' } });
  });
  it('stop (and background) saves the last reported position with push, THEN stops (Review Focus 1)', () => {
    const { s, engine, saves, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 42_000, durMs: 100_000 });
    // a stopped player reports 0: a save taken after the stop would write it
    const realStop = engine.stop; engine.stop = (pid) => { realStop(pid); engine.emit(pid, { kind: 'time', posMs: 0, durMs: 100_000 }); };
    const before = engine.calls.length; const savesBefore = saves.length; s.stop();
    expect(saves.length).toBe(savesBefore + 1);
    expect(saves.at(-1)).toMatchObject({ push: true, r: { pos: 42 } });
    expect(engine.calls.slice(before)).toEqual([`stop ${id}`]);
    expect(engine.lastUrl(id)).toBeNull();
  });
});

describe('after a stop (Home)', () => {
  it('play opens the stream again at the last position; nothing restarts by itself', () => {
    const { s, engine, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 42_000, durMs: 100_000 }); s.stop();
    const opens = () => engine.calls.filter((c) => c.startsWith('open')).length;
    expect(opens()).toBe(1);
    s.resume(); expect(engine.calls.at(-1)).toBe(`open ${id} live=false at=42000`);
  });
  it('live opens the same channel again', () => {
    const { s, engine, id } = rig(); s.play(live(2), [live(1), live(2)]); s.stop(); s.togglePause();
    expect(engine.lastUrl(id)).toContain('/2.ts');
  });
});

describe('starting and failing', () => {
  it('an error shows its kind; retry opens again at the last position (Review Focus 2)', () => {
    const { s, engine, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 });
    engine.emit(id, { kind: 'error', error: 'http', status: 403 });
    expect(s.view().error).toEqual({ kind: 'http', status: 403 });
    s.retry(); expect(engine.calls.at(-1)).toBe(`open ${id} live=false at=30000`); expect(s.view().error).toBeNull();
  });
  it('no first frame within 20 s is a start error, not a black screen forever (Review Focus 2)', () => {
    const { s, advance } = rig(); s.play(movie()); advance(START_TIMEOUT_MS + 1);
    expect(s.view().error).toEqual({ kind: 'start', status: 0 });
  });
  it('a first frame in time cancels the start timeout', () => {
    const { s, engine, advance, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'buffering' });
    engine.emit(id, { kind: 'firstFrame', afterMs: 800 }); advance(START_TIMEOUT_MS + 1);
    expect(s.view().error).toBeNull(); expect(s.view().firstFrameMs).toBe(800);
  });
  it('live: one quiet retry after an error, then the message', () => {
    const { s, engine, id } = rig(); s.play(live(1), [live(1)]); engine.emit(id, { kind: 'firstFrame', afterMs: 900 });
    engine.emit(id, { kind: 'error', error: 'network', status: 0 });
    expect(s.view().error).toBeNull(); expect(engine.calls.filter((c) => c.startsWith('open')).length).toBe(2);
    engine.emit(id, { kind: 'error', error: 'network', status: 0 });
    expect(s.view().error).toEqual({ kind: 'network', status: 0 });
  });
  it("live: a stream the provider ends is a stop, not an end (stick: frozen picture after quick channel changes)", () => {
    const { s, engine, id } = rig(); s.play(live(1), [live(1)]);
    engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'firstFrame', afterMs: 900 });
    engine.emit(id, { kind: 'state', state: 'ended' });
    expect(engine.calls.filter((c) => c.startsWith('open')).length).toBe(2); expect(s.view().error).toBeNull();
  });
  it('a movie that ends just ends', () => {
    const { s, engine, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'state', state: 'ended' });
    expect(engine.calls.filter((c) => c.startsWith('open')).length).toBe(1); expect(s.view().state).toBe('ended');
  });
  it('over the account limit the open is refused before reaching the provider', () => {
    const { s, engine } = rig({}, 0); s.play(movie());
    expect(s.view().error).toEqual({ kind: 'refused', status: 0 }); expect(engine.calls.some((c) => c.startsWith('open'))).toBe(false);
  });
  it('logs the first frame time and each state change (stick measurements), never twice the same state', () => {
    const { s, engine, logs, id } = rig(); s.play(movie());
    engine.emit(id, { kind: 'state', state: 'buffering' }); engine.emit(id, { kind: 'firstFrame', afterMs: 812 });
    engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'state', state: 'playing' });
    expect(logs.filter((l) => l.includes('first frame') || l.includes('state'))).toEqual(['player: state buffering', 'player: first frame 812 ms', 'player: state playing']);
  });
  it('logs each track list with its format and whether it is on or unsupported (stick: caption diagnosis)', () => {
    const { s, engine, logs, id } = rig(); s.play(live(1), [live(1)]);
    engine.emit(id, { kind: 'tracks', tracks: [{ type: 'audio', index: 0, lang: 'en', label: '', selected: true, mime: 'audio/ac3', supported: true },
      { type: 'text', index: 0, lang: '', label: '', selected: false, mime: 'application/cea-608', supported: false }] });
    expect(logs.at(-1)).toBe('player: tracks audio:en:audio/ac3:on text:-:application/cea-608:unsupported');
  });
  it('logs never carry the URL', () => {
    const { s, engine, logs, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'error', error: 'http', status: 404 }); s.retry(); s.stop();
    expect(logs.length).toBeGreaterThan(0); expect(logs.join('\n')).not.toContain('http://');
  });
  it('close releases the player; events after it do nothing', () => {
    const { s, engine, saves, id } = rig(); s.play(movie()); s.close();
    expect(engine.calls.at(-1)).toBe(`release ${id}`);
    engine.emit(id, { kind: 'time', posMs: 50_000, durMs: 100_000 }); expect(saves).toEqual([]);
  });
});

describe('review fixes', () => {
  it('picking another title saves the one playing, with push (review 2)', () => {
    const { s, engine, saves, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'firstFrame', afterMs: 1 });
    engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 });
    engine.emit(id, { kind: 'time', posMs: 40_000, durMs: 100_000 });   // within 15 s of the tick: not saved yet
    s.play({ ...movie(604), streamId: '78' });
    expect(saves.at(-1)).toMatchObject({ push: true, r: { tmdb: 603, pos: 40 } });
  });
  it('a save that throws never keeps the stream playing (review 3)', () => {
    const e2 = fakeEngine(); const s2 = createSession({ engine: e2, gate: createConnectionGate(() => null), now: () => 1_000_000,
      sink: { saved: () => null, save: () => { throw new Error('worker gone'); }, saveLocal: () => {} }, allowLan: () => false,
      setTimeout: () => 0, clearTimeout: () => {}, onView: () => {}, log: () => {} });
    const pid = s2.playerId; s2.play(movie()); e2.emit(pid, { kind: 'state', state: 'playing' }); e2.emit(pid, { kind: 'time', posMs: 30_000, durMs: 100_000 });
    expect(() => s2.pause()).not.toThrow(); expect(e2.calls).toContain(`pause ${pid}`);
    expect(() => s2.close()).not.toThrow(); expect(e2.calls.slice(-2)).toEqual([`stop ${pid}`, `release ${pid}`]);
  });
  it('after the start timeout the stream is stopped and its connection freed; OK opens it again (review 4)', () => {
    const { s, engine, advance, id } = rig({}, 1); s.play(movie()); advance(START_TIMEOUT_MS + 1);
    expect(s.view().error).toEqual({ kind: 'start', status: 0 }); expect(engine.calls.at(-1)).toBe(`stop ${id}`);
    s.retry(); expect(engine.calls.at(-1)).toBe(`open ${id} live=false at=0`);   // the gate (limit 1) let it in again
  });
  it('the view says when the stream was stopped (Home), so the screen can offer OK to play (review 5)', () => {
    const { s } = rig(); s.play(live(1), [live(1)]); expect(s.view().stopped).toBe(false);
    s.stop(); expect(s.view().stopped).toBe(true); s.resume(); expect(s.view().stopped).toBe(false);
  });
});

describe('review fixes (multi-lens)', () => {
  it("every open carries the 'Allow LAN sources' setting as it is now (owner O2)", () => {
    const off = rig(); off.s.play(movie()); expect(off.engine.calls).toContain(`open ${off.id} live=false at=0`);
    const on = rig({}, null, false, true); on.s.play(live(1), [live(1)]); expect(on.engine.calls).toContain(`open ${on.id} live=true at=0 lan`);
  });
  it('resumes only past 10 s, as desktop (F7)', () => {
    const a = rig({ 'pm:603': { pos: 9, done: false } }); a.s.play(movie()); expect(a.engine.calls).toContain(`open ${a.id} live=false at=0`);
    const b = rig({ 'pm:603': { pos: 10, done: false } }); b.s.play(movie()); expect(b.engine.calls).toContain(`open ${b.id} live=false at=10000`);
  });
  it('a failed resume lookup plays from the start and saves nothing for that play (F7, as desktop)', () => {
    const { s, engine, saves, id } = rig({}, null, true);
    expect(() => s.play(movie())).not.toThrow(); expect(engine.calls).toContain(`open ${id} live=false at=0`);
    engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 }); s.stop();
    expect(saves).toEqual([]);
  });
  it('stop twice (Home, then Back) saves and stops once (F9)', () => {
    const { s, engine, saves, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 }); const n = saves.length;
    s.stop(); s.close();
    expect(saves.length).toBe(n + 1); expect(engine.calls.filter((c) => c === `stop ${id}`)).toHaveLength(1);
  });
  it("the view never carries the stream URL (F11)", () => {
    const { s } = rig(); s.play(movie()); expect(JSON.stringify(s.view())).not.toContain('http://');
  });
  it('a refused open is an error like the others (F11)', () => {
    const { s } = rig({}, 0); s.play(movie()); expect(s.view().state).toBe('error');
  });
  it('a tick saves at exactly 15 s, not before, and never while not playing (tests lens)', () => {
    const { s, engine, saves, advance, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'firstFrame', afterMs: 1 });
    engine.emit(id, { kind: 'time', posMs: 30_000, durMs: 100_000 }); expect(saves).toHaveLength(1);
    advance(14_999); engine.emit(id, { kind: 'time', posMs: 45_000, durMs: 100_000 }); expect(saves).toHaveLength(1);
    advance(1); engine.emit(id, { kind: 'time', posMs: 45_000, durMs: 100_000 }); expect(saves).toHaveLength(2);
    engine.emit(id, { kind: 'state', state: 'buffering' }); advance(20_000); engine.emit(id, { kind: 'time', posMs: 46_000, durMs: 100_000 }); expect(saves).toHaveLength(2);
  });
  it("a channel that never starts after one that did still times out; the old channel's timer doesn't fail the new one (tests lens)", () => {
    const { s, engine, advance, id } = rig(); const list = [live(1), live(2)];
    s.play(list[0], list); engine.emit(id, { kind: 'firstFrame', afterMs: 500 });
    advance(15_000); s.channel(1); advance(6_000); expect(s.view().error).toBeNull();
    advance(14_001); expect(s.view().error).toEqual({ kind: 'start', status: 0 });
  });
  it('after a recovery (first frame) live gets its quiet retry again (tests lens)', () => {
    const { s, engine, id } = rig(); s.play(live(1), [live(1)]); const opens = () => engine.calls.filter((c) => c.startsWith('open')).length;
    engine.emit(id, { kind: 'firstFrame', afterMs: 1 }); engine.emit(id, { kind: 'error', error: 'network', status: 0 }); expect(opens()).toBe(2);
    engine.emit(id, { kind: 'firstFrame', afterMs: 1 }); engine.emit(id, { kind: 'error', error: 'network', status: 0 }); expect(opens()).toBe(3);
    expect(s.view().error).toBeNull();
  });
  it('the provider connection is freed on stop and on a start timeout (tests lens)', () => {
    const a = rig(); a.s.play(movie()); expect(a.gate.inUse('src1')).toBe(1); a.s.stop(); expect(a.gate.inUse('src1')).toBe(0);
    const b = rig(); b.s.play(movie()); b.advance(START_TIMEOUT_MS + 1); expect(b.gate.inUse('src1')).toBe(0);
  });
  it('live always opens as live, from the live edge, also after a stop and a retry (tests lens)', () => {
    const { s, engine, id } = rig(); s.play(live(1), [live(1)]); s.stop(); s.resume(); s.retry();
    expect(engine.calls.filter((c) => c.startsWith('open'))).toEqual(Array(3).fill(`open ${id} live=true at=0`));
  });
  it('an episode resumes from its own season and episode (tests lens)', () => {
    const { s, engine, id } = rig({ 'pe:1399:2:3': { pos: 120, done: false } });
    s.play({ kind: 'episode', sourceId: 'src1', streamId: '9001', seriesStreamId: '55', seriesTmdb: 1399, s: 2, e: 3, name: 'E', url: 'http://h/series/u/p/9001.mkv' });
    expect(engine.calls).toContain(`open ${id} live=false at=120000`);
  });
  it('play/pause toggles; seek moves by 10 s and never before 0 (tests lens)', () => {
    const { s, engine, id } = rig(); s.play(movie()); engine.emit(id, { kind: 'state', state: 'playing' }); engine.emit(id, { kind: 'time', posMs: 5_000, durMs: 100_000 });
    s.togglePause(); expect(engine.calls.at(-1)).toBe(`pause ${id}`);
    engine.emit(id, { kind: 'state', state: 'paused' }); s.togglePause(); expect(engine.calls.at(-1)).toBe(`play ${id}`);
    s.seekBy(10); expect(engine.calls.at(-1)).toBe(`seek ${id} 15000`); s.seekBy(-60); expect(engine.calls.at(-1)).toBe(`seek ${id} 0`);
  });
  it('no log line on any path carries the URL or its login (tests + privacy lenses)', () => {
    const r1 = rig({}, 0); r1.s.play(movie());
    const r2 = rig(); r2.s.play(live(1), [live(1)]); r2.engine.emit(r2.id, { kind: 'error', error: 'network', status: 0 }); r2.engine.emit(r2.id, { kind: 'error', error: 'http', status: 403 });
    r2.engine.emit(r2.id, { kind: 'tracks', tracks: [] }); r2.engine.emit(r2.id, { kind: 'state', state: 'ended' }); r2.s.retry(); r2.advance(START_TIMEOUT_MS + 1); r2.s.stop();
    for (const l of [...r1.logs, ...r2.logs]) { expect(l).not.toContain('http://'); expect(l).not.toContain('/u/p/'); }
    expect(r2.logs.some((l) => l.includes('quiet retry'))).toBe(true);
  });
});

describe('live channels', () => {
  it('several steps at once (a held key that rested) wrap around any distance', () => {
    const { s, engine, id } = rig(); const list = [live(1), live(2), live(3)];
    s.play(list[0], list); s.channel(-4); expect(engine.lastUrl(id)).toContain('/3.ts'); s.channel(5); expect(engine.lastUrl(id)).toContain('/2.ts');
  });
  it('Up/Down walks the list it was opened from, wrapping', () => {
    const { s, engine, id } = rig(); const list = [live(1), live(2), live(3)];
    s.play(list[0], list); s.channel(-1); expect(engine.lastUrl(id)).toContain('/3.ts'); s.channel(1); expect(engine.lastUrl(id)).toContain('/1.ts');
  });
  it('held Up: the newest channel is the one playing, with no error carried over (Review Focus 3)', () => {
    const { s, engine, id } = rig(); const list = [live(1), live(2), live(3)];
    s.play(list[0], list); s.channel(1); s.channel(1);
    expect(s.view().item).toMatchObject({ streamId: '3' }); expect(engine.lastUrl(id)).toContain('/3.ts'); expect(s.view().error).toBeNull();
  });
  it('live never saves progress', () => {
    const { s, engine, saves, id } = rig(); s.play(live(1), [live(1)]); engine.emit(id, { kind: 'state', state: 'playing' });
    engine.emit(id, { kind: 'time', posMs: 60_000, durMs: null }); s.stop(); expect(saves).toEqual([]);
  });
});
