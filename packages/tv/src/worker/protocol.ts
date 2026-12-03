// Messages between the UI, the data worker and the sync worker. The data requests, replies and events are desktop's
// (@sbtltv/core data-protocol); the envelopes and the TV's control set are here.
import type { ControlReply, DataEvent, DataReply, DataRequest, DataSettings, DataTable, Source, SyncProgress } from '@sbtltv/core';
import type { SearchProfile, SearchProfileRequest } from './search-profile';
import type { SyncJob } from '@sbtltv/data';
import type { SelfTestResult } from '../selftest/runner';
export type { SelfTestResult };

// UI -> data worker. Logins travel inside `sources`; workers never write them anywhere.
export type TvControl =
  | { type: 'init'; sources: Source[]; settings: DataSettings; appVersion: string }
  | { type: 'sources'; sources: Source[] }
  | { type: 'settings'; settings: DataSettings }
  | { type: 'deleteSource'; sourceId: string }
  | { type: 'shutdown' }
  // The app went to the background / came back (AppState), and Android's low-memory signal (onTrimMemory level).
  | { type: 'lifecycle'; state: 'background' | 'active' }
  | { type: 'trim'; level: number }
  // Debug screen only (stick test, proofs): run one job and say when it ended; row counts; worker proofs.
  | { type: 'debug-job'; job: SyncJob; tag: number; manual?: boolean }   // manual: unparks, as a Sync press does
  | { type: 'debug-counts'; tag: number }
  | { type: 'debug-status'; tag: number }   // stick test: which job workers are up, background or not
  | { type: 'debug-search-profile'; tag: number; request: SearchProfileRequest }   // stick: guide search split into parts
  | { type: 'debug-kill'; lane: 'sync' | 'quick' }   // stick test: kill a lane's worker as a crash would
  | { type: 'debug-proof'; cmd: 'selftest' | 'cancel-test' };
export type ToData = { t: 'req'; req: DataRequest } | { t: 'ctl'; msg: TvControl };

export type ProofReply =
  | { runtime: 'data' | 'sync'; results: SelfTestResult[] }
  | { runtime: 'sync'; cancel: { ok: boolean; detail: string } }
  | { error: string };
export type TvControlReply =
  | ControlReply
  | { type: 'debug-job-done'; tag: number }
  | { type: 'debug-counts'; tag: number; counts: Record<string, number> }
  | { type: 'debug-status'; tag: number; workers: { sync: boolean; quick: boolean }; background: boolean }
  | { type: 'debug-search-profile'; tag: number; profile: SearchProfile | null; error?: string }
  | { type: 'debug-proof'; reply: ProofReply };
export type FromData = { t: 'reply'; reply: DataReply } | { t: 'event'; ev: DataEvent } | { t: 'ctl'; reply: TvControlReply };

// data worker <-> sync worker
export interface SyncInit { dbPath: string; tempDir: string; tmdbPath: string; stagingDir: string; settings: DataSettings; sources: Source[] }
export type ToSync =
  | ({ type: 'init' } & SyncInit)
  | { type: 'sources'; sources: Source[] }
  | { type: 'settings'; settings: DataSettings }
  | { type: 'job'; job: SyncJob }
  | { type: 'shutdown' }
  | { type: 'debug-proof'; cmd: 'selftest' | 'cancel-test' };
export type FromSync =
  | { type: 'ready' }
  | { type: 'job-finished' }
  | { type: 'progress'; progress: SyncProgress }
  | { type: 'changed'; tables: DataTable[]; sourceId: string | null }
  | { type: 'log'; category: string; message: string }
  | { type: 'reset'; reason: string }
  | { type: 'fatal'; error: string }
  | { type: 'debug-proof'; reply: ProofReply }
  | { type: 'probe'; part: string };
