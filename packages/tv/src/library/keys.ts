import { useEffect, useRef } from 'react';
import { BackHandler, DeviceEventEmitter } from 'react-native';
import { native } from '../native/sbtl-native';

export type RemoteKey = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back' | 'menu' | 'next' | 'prev' | 'playpause' | 'play' | 'pause';
export interface RemotePress { key: RemoteKey; repeat: number; at: number; now: number }

// The remote while this screen is mounted: keys come to JS (MainActivity, KeyCapture) and Android's focus is off;
// unmounting gives them back. The newest handler is used without re-subscribing.
export function useRemoteKeys(handler: (p: RemotePress) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    native.captureKeys(true);
    const sub = DeviceEventEmitter.addListener('tvkey', (p: RemotePress) => ref.current(p));
    // Android 16 sends Back through the back-press dispatcher, not dispatchKeyEvent: give it to the screen too
    // (at/now 0: no press time, the perf meter skips it).
    const back = BackHandler.addEventListener('hardwareBackPress', () => { ref.current({ key: 'back', repeat: 0, at: 0, now: 0 }); return true; });
    return () => { sub.remove(); back.remove(); native.captureKeys(false); };
  }, []);
}
