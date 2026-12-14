import { describe, expect, it, vi } from 'vitest';
import { syncProgressSink } from './progress-sink';
import type { ListEntry } from '../lists/types';

const pmEntry: ListEntry = { key: 'pm:603', record: { k: 'pm', tmdb: 603, name: 'M', pos: 600, dur: 6000, done: false, at: 1 }, local: null };
const reader = { entries: (kind: string) => (kind === 'pm' ? [pmEntry] : []), localProgress: (k: string) => (k === 'lm:s:77' ? { pos: 30, dur: 100, done: true, at: 1, name: 'X' } : null) };

describe('progress sink', () => {
  it('reads Sync progress and local-only progress from the lists', () => {
    const sink = syncProgressSink({ change: vi.fn(), localProgress: vi.fn() }, reader);
    expect(sink.saved('pm:603')).toEqual({ pos: 600, done: false }); expect(sink.saved('pm:1')).toBeNull();
    expect(sink.saved('lm:s:77')).toEqual({ pos: 30, done: true }); expect(sink.saved('le:s:1:1:1')).toBeNull();
  });
  it('writes through Sync: records with their local part and push flag, local-only progress apart', () => {
    const change = vi.fn(); const localProgress = vi.fn(); const sink = syncProgressSink({ change, localProgress }, reader);
    sink.save({ k: 'pm', tmdb: 603, name: 'M', pos: 700, dur: 6000, done: false, at: 2 }, { streamId: '77' }, false);
    expect(change).toHaveBeenCalledWith({ k: 'pm', tmdb: 603, name: 'M', pos: 700, dur: 6000, done: false, at: 2 }, { local: { streamId: '77' }, push: false });
    sink.saveLocal('lm:s:77', { pos: 1, dur: 2, done: false, at: 3, name: 'X' });
    expect(localProgress).toHaveBeenCalledWith('lm:s:77', { pos: 1, dur: 2, done: false, at: 3, name: 'X' });
  });
  it('a watchlist entry under a key is not progress', () => {
    const sink = syncProgressSink({ change: vi.fn(), localProgress: vi.fn() }, { ...reader, entries: () => [{ key: 'pm:603', record: { k: 'wl', type: 'movie', tmdb: 603, name: 'M', at: 1 }, local: null }] });
    expect(sink.saved('pm:603')).toBeNull();
  });
});
