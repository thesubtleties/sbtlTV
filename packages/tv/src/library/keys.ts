import { useEffect, useRef } from 'react';
import { DeviceEventEmitter } from 'react-native';
import { native } from '../native/sbtl-native';

export type RemoteKey = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back' | 'menu' | 'next' | 'prev';
export interface RemotePress { key: RemoteKey; repeat: number; at: number; now: number }

// The remote while this screen is mounted: keys come to JS (MainActivity, KeyCapture) and Android's focus is off;
// unmounting gives them back. The newest handler is used without re-subscribing.
export function useRemoteKeys(handler: (p: RemotePress) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    native.captureKeys(true);
    const sub = DeviceEventEmitter.addListener('tvkey', (p: RemotePress) => ref.current(p));
    return () => { sub.remove(); native.captureKeys(false); };
  }, []);
}
