// Starts the supervised data worker and hands back the UI's client for it (one per app). Also tells the data worker
// where the app is (front / background, AppState) and passes on Android's low-memory signal.
import { AppState } from 'react-native';
import { Worker } from '@ammarahmed/react-native-workers';
import { native } from '../native/sbtl-native';
import { createDataClient, type DataClient } from './data-client';
import type { FromData, ToData } from '../worker/protocol';

export function startDataClient(): DataClient {
  const client = createDataClient(() => {
    const w = new Worker('../worker/data-worker', { nativeModules: true });
    return {
      post: (m: ToData) => w.postMessage(m),
      onMessage: (f) => { w.onmessage = (e: { data: FromData }) => f(e.data); },
      onError: (f) => { w.onerror = (e: unknown) => f(String((e as { message?: string }).message ?? e)); },
      terminate: () => w.terminate(),
    };
  });
  // Where the app is from the first moment (the data worker keeps it, also before init).
  client.control({ type: 'lifecycle', state: AppState.currentState === 'active' ? 'active' : 'background' });
  const app = AppState.addEventListener('change', (s) => { if (s === 'active' || s === 'background') client.control({ type: 'lifecycle', state: s }); });
  const offTrim = native.onTrimMemory((level) => client.control({ type: 'trim', level }));
  return { ...client, close: () => { app.remove(); offTrim(); client.close(); } };
}
