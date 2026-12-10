// The lists file on the device: app-private documents (excluded from backups), opened once in the UI runtime, where
// Sync runs. Old removals past Sync's age go at open.
import { native } from '../native/sbtl-native';
import { openOpDb } from '../platform/db';
import { openListsStore } from './store';
import type { ListsStore } from './types';

let store: ListsStore | null = null;
export function getListsStore(): ListsStore {
  if (!store) {
    store = openListsStore(openOpDb(`${native.dirs().document}/lists.sqlite`, { readOnly: false, busyTimeoutMs: 2000 }));
    store.prune(Date.now());
  }
  return store;
}
