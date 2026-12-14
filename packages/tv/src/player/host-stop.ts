// The activity leaving the screen for real (MainActivity.onStop: Home, another app, sleep). React Native's AppState
// 'background' also fires under an overlay (Alexa, quick settings), where playback should go on (audio focus handles
// Alexa's speech). Review F3, owner 2026-12-11.
import { DeviceEventEmitter } from 'react-native';

export function onHostStop(fn: () => void): () => void {
  const sub = DeviceEventEmitter.addListener('tvhost', (e: { state?: string }) => { if (e?.state === 'stop') fn(); });
  return () => sub.remove();
}
