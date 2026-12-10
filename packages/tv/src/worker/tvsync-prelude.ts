// SECOND import of Sync's worker, right after ./prelude: the globals the shared relay code reads while its modules load
// (pairing.ts builds Buffers at load time), so they must exist before any of them is evaluated.
import { installSyncWorkerGlobals } from './tvsync-globals';

installSyncWorkerGlobals();
