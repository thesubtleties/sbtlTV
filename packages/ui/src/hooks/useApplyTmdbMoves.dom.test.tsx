// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useApplyTmdbMoves } from './useApplyTmdbMoves';

const listeners: ((p: { stage: string; state: string }) => void)[] = [];
vi.mock('../data/client', () => ({ data: { onSync: (cb: (p: { stage: string; state: string }) => void) => { listeners.push(cb); return () => {}; } } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let host: HTMLElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); listeners.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('useApplyTmdbMoves', () => {
  it('applies pending moves at start and after each TMDB match pass (not when one starts, not after other stages)', async () => {
    const apply = vi.fn(async () => {});
    const Probe = () => { useApplyTmdbMoves(apply); return null; };
    await act(async () => { root.render(createElement(Probe)); });
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => { listeners.forEach((l) => l({ stage: 'tmdb', state: 'started' })); });
    await act(async () => { listeners.forEach((l) => l({ stage: 'vod', state: 'finished' })); });
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => { listeners.forEach((l) => l({ stage: 'tmdb', state: 'finished' })); });
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
