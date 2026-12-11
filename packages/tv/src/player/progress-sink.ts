// The session's saves go to the lists through Sync's worker (the lists' only writer); reads come from the screens'
// read-only lists reader: Sync records (pm:/pe:) and this TV's own progress for titles without a TMDB match (lm:/le:).
import type { ListsReader } from '../lists/reader';
import type { ListKind } from '../lists/types';
import type { TvSyncClient } from '../sync/client';
import type { ProgressSink } from './session';

export function syncProgressSink(sync: Pick<TvSyncClient, 'change' | 'localProgress'>, reader: Pick<ListsReader, 'entries' | 'localProgress'>): ProgressSink {
  return {
    saved(key) {
      if (key.startsWith('lm:') || key.startsWith('le:')) { const p = reader.localProgress(key); return p && { pos: p.pos, done: p.done }; }
      const kind = key.slice(0, key.indexOf(':')) as ListKind;
      const r = reader.entries(kind).find((e) => e.key === key)?.record;
      return r && (r.k === 'pm' || r.k === 'pe') ? { pos: r.pos, done: r.done } : null;
    },
    save(record, local, push) { sync.change(record, { local, push }); },
    saveLocal(key, value) { sync.localProgress(key, value); },
  };
}
