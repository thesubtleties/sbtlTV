// The player's remote (owner's controls, 2026-11-23..26 rounds): VOD OK opens the controls without pausing, move over
// to pause; live OK = channel strip, Up/Down without it changes channel; the remote's play/pause keys work anywhere;
// Back closes what is open, then leaves. Menu = the dimmed full-screen panel (the guide's stand-in for cost checks).
import type { RemoteKey } from '../library/keys';

export type Overlay = 'none' | 'controls' | 'channels' | 'panel';
export type Action = null | 'togglePause' | 'pause' | 'play' | 'seekBack' | 'seekFwd' | 'chUp' | 'chDown' | 'exit' | 'audio' | 'captions';
const ONCE: readonly RemoteKey[] = ['ok', 'back', 'menu', 'playpause', 'play', 'pause'];
/** The controls strip's buttons, left to right. */
export const CONTROL_ACTIONS = ['seekBack', 'togglePause', 'seekFwd', 'audio', 'captions'] as const;

export function onKey(o: { kind: 'live' | 'vod'; overlay: Overlay; focus: number; key: RemoteKey; repeat: number }): { overlay: Overlay; focus: number; action: Action } {
  const r = (overlay: Overlay, action: Action = null, focus = o.focus) => ({ overlay, focus, action });
  // A held OK, Back, Menu or play/pause acts once (a held Back left two screens; review F4)
  if (o.repeat > 0 && ONCE.includes(o.key)) return r(o.overlay);
  if (o.key === 'playpause') return r(o.overlay, 'togglePause');
  if (o.key === 'pause') return r(o.overlay, 'pause');
  if (o.key === 'play') return r(o.overlay, 'play');
  if (o.key === 'back') return o.overlay === 'none' ? r('none', 'exit') : r('none');
  if (o.key === 'menu') return r(o.overlay === 'panel' ? 'none' : 'panel');
  if (o.overlay === 'panel') return r('panel');   // its list scrolls with Up/Down (the screen moves it)
  if (o.overlay === 'none') {
    if (o.kind === 'live' && o.key === 'up') return r('none', 'chUp');
    if (o.kind === 'live' && o.key === 'down') return r('none', 'chDown');
    // Test screen only: live captions have no strip yet (live Left/Right become rewind later)
    if (o.kind === 'live' && o.key === 'right') return r('none', 'captions');
    if (o.key === 'ok') return o.kind === 'live' ? r('channels') : r('controls', null, 1);
    return r('none');
  }
  if (o.overlay === 'channels') {
    if (o.key === 'up') return r('channels', 'chUp');
    if (o.key === 'down') return r('channels', 'chDown');
    if (o.key === 'ok') return r('none');
    return r('channels');
  }
  if (o.key === 'left') return r('controls', null, Math.max(0, o.focus - 1));
  if (o.key === 'right') return r('controls', null, Math.min(CONTROL_ACTIONS.length - 1, o.focus + 1));
  if (o.key === 'ok') return r('controls', CONTROL_ACTIONS[o.focus] ?? null);
  return r('controls');
}

/** How long a held Up/Down must rest before the channel it reached opens. */
export const CHANNEL_SETTLE_MS = 400;
/**
 * Live channel changes: a single press opens at once; while Up/Down is held (key repeat) the steps add up and the
 * channel opens once the key rests (a held key opened ~20 streams a second, each a provider connection; review F4).
 */
export function createChannelStepper(apply: (steps: number) => void, t: { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void }) {
  let pending = 0; let timer: unknown = null;
  return {
    step(dir: 1 | -1, repeat: number) {
      if (repeat === 0 && timer === null) { apply(dir); return; }
      pending += dir;
      if (timer !== null) t.clearTimeout(timer);
      timer = t.setTimeout(() => { timer = null; const n = pending; pending = 0; if (n) apply(n); }, CHANNEL_SETTLE_MS);
    },
    cancel() { if (timer !== null) t.clearTimeout(timer); timer = null; pending = 0; },
  };
}
