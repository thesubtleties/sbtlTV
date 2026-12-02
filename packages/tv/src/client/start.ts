// Starts the data worker and hands back the UI's client for it (one per app).
import { Worker } from '@ammarahmed/react-native-workers';
import { createDataClient, type DataClient } from './data-client';
import type { FromData, ToData } from '../worker/protocol';

export function startDataClient(): DataClient {
  const w = new Worker('../worker/data-worker', { nativeModules: true });
  return createDataClient({
    post: (m: ToData) => w.postMessage(m),
    onMessage: (f) => { w.onmessage = (e: { data: FromData }) => f(e.data); },
    onError: (f) => { w.onerror = (e: unknown) => f(String((e as { message?: string }).message ?? e)); },
    terminate: () => w.terminate(),
  });
}
