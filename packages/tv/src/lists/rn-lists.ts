// The lists on the device for screens: a read-only connection to the file Sync's worker writes (tvsync-worker.ts owns
// the only writer). App-private documents, excluded from backups.
import { native } from '../native/sbtl-native';
import { openOpDb } from '../platform/db';
import { openListsReader, type ListsReader } from './reader';

let reader: ListsReader | null = null;
export function getListsReader(): ListsReader {
  return (reader ??= openListsReader(openOpDb(`${native.dirs().document}/lists.sqlite`, { readOnly: true, busyTimeoutMs: 2000 })));
}
