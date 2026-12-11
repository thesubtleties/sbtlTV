import { describe, expect, it } from 'vitest';
import { createChannelStepper, onKey } from './keymap';

const k = (o: Partial<Parameters<typeof onKey>[0]>) => onKey({ kind: 'vod', overlay: 'none', focus: 1, key: 'ok', repeat: 0, ...o });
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

describe('held keys (review F4)', () => {
  it('a held OK, Back, Menu or play/pause acts once', () => {
    for (const key of ['ok', 'back', 'menu', 'playpause'] as const) expect(k({ key, repeat: 1 })).toEqual({ overlay: 'none', focus: 1, action: null });
  });
  it('held Left/Right still move along the controls', () => {
    expect(k({ overlay: 'controls', focus: 2, key: 'left', repeat: 3 }).focus).toBe(1);
  });
});

describe('channel strip and panel keys (tests lens)', () => {
  it('in the channel strip Up/Down change channel and OK closes it', () => {
    expect(k({ kind: 'live', overlay: 'channels', key: 'up' })).toMatchObject({ overlay: 'channels', action: 'chUp' });
    expect(k({ kind: 'live', overlay: 'channels', key: 'down' })).toMatchObject({ overlay: 'channels', action: 'chDown' });
    expect(k({ kind: 'live', overlay: 'channels', key: 'ok' })).toMatchObject({ overlay: 'none', action: null });
  });
  it('the panel keeps every key but Back and Menu to itself', () => {
    for (const key of ['up', 'down', 'left', 'right', 'ok'] as const) expect(k({ overlay: 'panel', key })).toEqual({ overlay: 'panel', focus: 1, action: null });
  });
});

describe('channel stepper (review F4: held Up opened ~20 streams a second)', () => {
  const rig = () => {
    const opened: number[] = []; let fire: (() => void) | null = null;
    const st = createChannelStepper((n) => opened.push(n), { setTimeout: (f) => { fire = f; return 1; }, clearTimeout: () => { fire = null; } });
    return { st, opened, settle: () => { const f = fire; fire = null; f?.(); } };
  };
  it('a single press changes channel at once', () => {
    const { st, opened } = rig(); st.step(1, 0); expect(opened).toEqual([1]);
  });
  it('a held key moves along the list and opens only where it stops', () => {
    const { st, opened, settle } = rig(); st.step(-1, 0); st.step(-1, 1); st.step(-1, 2); st.step(-1, 3);
    expect(opened).toEqual([-1]); settle(); expect(opened).toEqual([-1, -3]);
  });
  it('a new press while a hold is settling joins it', () => {
    const { st, opened, settle } = rig(); st.step(1, 0); st.step(1, 1); st.step(1, 0); settle(); expect(opened).toEqual([1, 2]);
  });
});
