import { describe, expect, it, vi } from 'vitest';
import { syncProgressSink } from './progress-sink';

describe('progress sink', () => {
  it('reads saved progress from the lists and writes through Sync with the local part and push flag', () => {
    const change = vi.fn();
    const sink = syncProgressSink({ change }, (k) => (k === 'pm:603' ? { key: k, record: { k: 'pm', tmdb: 603, name: 'M', pos: 600, dur: 6000, done: false, at: 1 }, local: null } : null));
    expect(sink.saved('pm:603')).toEqual({ pos: 600, done: false }); expect(sink.saved('pm:1')).toBeNull();
    sink.save({ k: 'pm', tmdb: 603, name: 'M', pos: 700, dur: 6000, done: false, at: 2 }, { streamId: '77' }, false);
    expect(change).toHaveBeenCalledWith({ k: 'pm', tmdb: 603, name: 'M', pos: 700, dur: 6000, done: false, at: 2 }, { local: { streamId: '77' }, push: false });
  });
  it('a watchlist entry under a key is not progress', () => {
    const sink = syncProgressSink({ change: vi.fn() }, (k) => ({ key: k, record: { k: 'wl', type: 'movie', tmdb: 603, name: 'M', at: 1 }, local: null }));
    expect(sink.saved('pm:603')).toBeNull();
  });
});
