import { describe, expect, it, vi } from 'vitest';
import { media3Engine } from './media3-engine';
import type { RawPlayerEvent } from '../native/wrap';

const raw = (p: Partial<RawPlayerEvent>): RawPlayerEvent => ({ id: 1, seq: 1, kind: 'state', state: '', posMs: -1, durMs: -1, error: '', status: 0, tracks: '', stats: '', afterMs: -1, ...p });
function fakeNative() {
  let listener: ((e: RawPlayerEvent) => void) | null = null; let next = 1;
  const n = {
    playerCreate: vi.fn(() => next++), playerRelease: vi.fn(), playerOpen: vi.fn(() => true), playerPlay: vi.fn(), playerPause: vi.fn(),
    playerSeek: vi.fn(), playerStop: vi.fn(), playerSelectTrack: vi.fn(),
    onPlayerEvent: vi.fn((fn: (e: RawPlayerEvent) => void) => { listener = fn; return () => { listener = null; }; }),
  };
  return { n, fire: (e: RawPlayerEvent) => listener?.(e) };
}

describe('Media3 engine', () => {
  it('routes events to their own player only, decoded', () => {
    const { n, fire } = fakeNative(); const e = media3Engine(n);
    const a = e.create(); const b = e.create(); const got: unknown[] = []; const gotB: unknown[] = [];
    e.open(a, 'u', { live: true, startAtMs: 0, allowLan: false }); e.open(b, 'u', { live: true, startAtMs: 0, allowLan: false });
    e.on(a, (x) => got.push(x)); e.on(b, (x) => gotB.push(x));
    fire(raw({ id: a, kind: 'time', posMs: 5000, durMs: -1 }));
    fire(raw({ id: a, kind: 'error', error: 'http', status: 403 }));
    fire(raw({ id: a, kind: 'tracks', tracks: '[{"type":"audio","index":0,"lang":"en","label":"","selected":true,"mime":"audio/ac3","supported":true}]' }));
    fire(raw({ id: b, kind: 'state', state: 'playing' }));
    expect(got).toEqual([{ kind: 'time', posMs: 5000, durMs: null }, { kind: 'error', error: 'http', status: 403 },
      { kind: 'tracks', tracks: [{ type: 'audio', index: 0, lang: 'en', label: '', selected: true, mime: 'audio/ac3', supported: true }] }]);
    expect(gotB).toEqual([{ kind: 'state', state: 'playing' }]);
  });
  it('an unknown kind, state or error, or bad JSON, is dropped or made safe (never throws into the emitter)', () => {
    const { n, fire } = fakeNative(); const e = media3Engine(n); const a = e.create(); const got: unknown[] = [];
    e.open(a, 'u', { live: true, startAtMs: 0, allowLan: false }); e.on(a, (x) => got.push(x));
    fire(raw({ id: a, kind: 'nonsense' })); fire(raw({ id: a, kind: 'tracks', tracks: '{bad' }));
    fire(raw({ id: a, kind: 'state', state: 'weird' })); fire(raw({ id: a, kind: 'error', error: 'weird', status: 0 }));
    expect(got).toEqual([{ kind: 'error', error: 'other', status: 0 }]);
  });
  it('a track that is not well formed is left out; the rest come through (review F11)', () => {
    const { n, fire } = fakeNative(); const e = media3Engine(n); const a = e.create(); const got: unknown[] = [];
    e.open(a, 'u', { live: true, startAtMs: 0, allowLan: false }); e.on(a, (x) => got.push(x));
    const ok = { type: 'text', index: 0, lang: '', label: '', selected: false, mime: 'application/cea-608', supported: true };
    fire(raw({ id: a, kind: 'tracks', tracks: JSON.stringify([ok, { type: 'video', index: 0 }, { ...ok, index: 'x' }, null]) }));
    expect(got).toEqual([{ kind: 'tracks', tracks: [ok] }]);
  });
  it('one subscriber throwing does not stop the others', () => {
    const { n, fire } = fakeNative(); const e = media3Engine(n); const a = e.create(); const got: unknown[] = [];
    e.open(a, 'u', { live: true, startAtMs: 0, allowLan: false }); e.on(a, () => { throw new Error('x'); }); e.on(a, (x) => got.push(x));
    expect(() => fire(raw({ id: a, kind: 'state', state: 'paused' }))).not.toThrow();
    expect(got).toEqual([{ kind: 'state', state: 'paused' }]);
  });
  it('open passes the URL through', () => {
    const { n } = fakeNative(); const e = media3Engine(n); const a = e.create();
    e.open(a, 'http://h/u/p/1.ts', { live: true, startAtMs: 0, allowLan: false });
    expect(n.playerOpen).toHaveBeenCalledWith(a, 'http://h/u/p/1.ts', true, 0, 1, false);
    e.open(a, 'u', { live: false, startAtMs: 5, allowLan: true }); expect(n.playerOpen).toHaveBeenLastCalledWith(a, 'u', false, 5, 2, true);
  });
  it("events of an earlier open, or of a stopped one, are dropped (review: native events can't say which open they belong to)", () => {
    const { n, fire } = fakeNative(); const e = media3Engine(n); const a = e.create(); const got: unknown[] = [];
    e.on(a, (x) => got.push(x));
    e.open(a, 'u1', { live: true, startAtMs: 0, allowLan: false }); e.open(a, 'u2', { live: true, startAtMs: 0, allowLan: false });
    expect(n.playerOpen.mock.calls.map((c) => (c as unknown[])[4])).toEqual([1, 2]);
    fire(raw({ id: a, seq: 1, kind: 'state', state: 'playing' })); fire(raw({ id: a, seq: 1, kind: 'firstFrame', afterMs: 300 }));
    fire(raw({ id: a, seq: 1, kind: 'time', posMs: 900_000, durMs: -1 }));
    expect(got).toEqual([]);
    fire(raw({ id: a, seq: 2, kind: 'firstFrame', afterMs: 500 }));
    expect(got).toEqual([{ kind: 'firstFrame', afterMs: 500 }]);
    e.stop(a); fire(raw({ id: a, seq: 2, kind: 'time', posMs: 0, durMs: 100 }));
    expect(got).toHaveLength(1);
  });
  it('release unsubscribes the player and releases it natively', () => {
    const { n, fire } = fakeNative(); const e = media3Engine(n); const a = e.create(); const got: unknown[] = [];
    e.open(a, 'u', { live: true, startAtMs: 0, allowLan: false }); e.on(a, (x) => got.push(x)); e.release(a); fire(raw({ id: a, kind: 'state', state: 'playing' }));
    expect(got).toEqual([]); expect(n.playerRelease).toHaveBeenCalledWith(a);
  });
});
