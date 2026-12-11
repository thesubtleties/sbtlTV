import { describe, expect, it } from 'vitest';
import { onKey } from './keymap';

const k = (o: Partial<Parameters<typeof onKey>[0]>) => onKey({ kind: 'vod', overlay: 'none', focus: 1, key: 'ok', ...o });
describe('player keys (owner controls rounds)', () => {
  it('VOD: OK opens the controls without pausing; OK again on play/pause toggles', () => {
    expect(k({})).toEqual({ overlay: 'controls', focus: 1, action: null });
    expect(k({ overlay: 'controls', focus: 1 })).toMatchObject({ action: 'togglePause' });
  });
  it("the remote's pause/play keys work anywhere", () => {
    expect(k({ key: 'playpause' }).action).toBe('togglePause'); expect(k({ key: 'pause', overlay: 'controls' }).action).toBe('pause');
    expect(k({ key: 'play', overlay: 'panel' }).action).toBe('play');
  });
  it('live: Up/Down without a strip change channel; OK opens the channel strip; Back closes an overlay, then exits', () => {
    expect(k({ kind: 'live', key: 'up' }).action).toBe('chUp'); expect(k({ kind: 'live', key: 'down' }).action).toBe('chDown');
    expect(k({ kind: 'live' })).toMatchObject({ overlay: 'channels' });
    expect(k({ kind: 'live', overlay: 'channels', key: 'back' })).toMatchObject({ overlay: 'none', action: null });
    expect(k({ kind: 'live', key: 'back' }).action).toBe('exit');
  });
  it('live (test screen only): Right with nothing open cycles captions; later Left/Right become rewind', () => {
    expect(k({ kind: 'live', key: 'right' })).toEqual({ overlay: 'none', focus: 1, action: 'captions' });
    expect(k({ key: 'right' }).action).toBeNull();
  });
  it('VOD: Up/Down without an overlay do nothing (no channels)', () => {
    expect(k({ key: 'up' })).toEqual({ overlay: 'none', focus: 1, action: null });
  });
  it('Menu opens the dimmed full-screen panel (guide stand-in); Back or Menu closes it', () => {
    expect(k({ key: 'menu' }).overlay).toBe('panel'); expect(k({ overlay: 'panel', key: 'back' }).overlay).toBe('none');
    expect(k({ overlay: 'panel', key: 'menu' }).overlay).toBe('none');
  });
  it('controls: Left/Right move focus within the five buttons; OK on seek buttons seeks', () => {
    expect(k({ overlay: 'controls', focus: 1, key: 'left' }).focus).toBe(0);
    expect(k({ overlay: 'controls', focus: 0, key: 'left' }).focus).toBe(0);
    expect(k({ overlay: 'controls', focus: 4, key: 'right' }).focus).toBe(4);
    expect(k({ overlay: 'controls', focus: 0 }).action).toBe('seekBack'); expect(k({ overlay: 'controls', focus: 2 }).action).toBe('seekFwd');
    expect(k({ overlay: 'controls', focus: 3 }).action).toBe('audio'); expect(k({ overlay: 'controls', focus: 4 }).action).toBe('captions');
  });
});
