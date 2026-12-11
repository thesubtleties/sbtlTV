// The session's saves go to the lists through Sync's worker (the lists' only writer); reads come from the screens'
// read-only lists reader.
import type { ListEntry } from '../lists/types';
import type { TvSyncClient } from '../sync/client';
import type { ProgressSink } from './session';

export function syncProgressSink(sync: Pick<TvSyncClient, 'change'>, read: (key: string) => ListEntry | null): ProgressSink {
  return {
    saved(key) { const r = read(key)?.record; return r && (r.k === 'pm' || r.k === 'pe') ? { pos: r.pos, done: r.done } : null; },
    save(record, local, push) { sync.change(record, { local, push }); },
  };
}
