import { describe, expect, it, vi } from 'vitest';
import type { EngineDeps, JoinPayload, SyncEngine } from '@sbtltv/mailbox/client/sync-engine';
import type { SyncRecord } from '@sbtltv/core';
import type { SyncFiles } from '@sbtltv/mailbox/client/sync-store';
import { createTvSync } from './service';
import { open, pm, wl } from '../lists/test-records';

const memFiles = (): SyncFiles => { let t: string | null = null; return { read: () => t, write: (x) => { t = x; }, remove: () => { t = null; }, keepAside: () => { t = null; } }; };
const sealer = { available: () => true, seal: (s: string) => s, open: (s: string) => s };
/** A stand-in engine: records calls, and hands the test the deps the service gave it. */
function rig(opts: { status?: string; settings?: Record<string, unknown> } = {}) {
  let deps!: EngineDeps;
  const calls: string[] = [];
  const recorded: SyncRecord[][] = [];
  const confirmed: SyncRecord[][] = [];
  const engine = {
    start: () => calls.push('start'), stop: () => calls.push('stop'), flush: async () => { calls.push('flush'); },
    nudge: () => calls.push('nudge'), record: (r: SyncRecord[]) => recorded.push(r), confirm: (r: SyncRecord[]) => confirmed.push(r),
    view: () => ({ status: opts.status ?? 'off' }), joinPayload: async () => { calls.push('joinPayload'); return { key: 'k', computers: [] }; },
    activateJoin: async (_j: JoinPayload, name: string) => { calls.push(`activateJoin:${name}`); },
  } as unknown as SyncEngine;
  const lists = open();
  const current = { ...(opts.settings ?? {}) };
  const settings = { settings: () => current, setSettings: vi.fn(async (v: Record<string, unknown>) => { Object.assign(current, v); }) };
  const s = createTvSync({ files: memFiles(), sealer, lists, settings: settings as never, transport: () => ({}) as never, log: () => {}, onView: () => {}, timers: false,
    makeEngine: (d) => { deps = d; return engine; } });
  return { s, deps: () => deps, calls, recorded, confirmed, lists, settings };
}

describe('TV Sync service', () => {
  it("is the engine's 'TV'", () => { expect(rig().deps().defaultName).toBe('TV'); });

  it("hands the engine the app's box codec (native on the TV)", () => {
    const box = { seal: () => 's', open: () => 'o' };
    let got: unknown;
    createTvSync({ files: memFiles(), sealer, lists: open(), settings: { settings: () => ({}), setSettings: async () => {} }, transport: () => ({}) as never, log: () => {}, onView: () => {}, timers: false, box,
      makeEngine: (d) => { got = d.box; return { view: () => ({ status: 'off' }) } as unknown as SyncEngine; } });
    expect(got).toBe(box);
  });

  it('received winners are written to the lists, then confirmed', () => {
    const r = rig(); r.lists.local(pm(9, 99));
    r.deps().onApply([wl(5), pm(1, 1)]);
    expect(r.lists.counts()).toMatchObject({ wl: 1, pm: 1 });
    expect(r.lists.entries('pm')[0].record).toEqual(pm(9, 99));
    expect(r.confirmed).toEqual([[wl(5), pm(1, 1)]]);
  });

  it('a lists write that fails confirms nothing (the records come again)', () => {
    const r = rig(); r.lists.close();
    r.deps().onApply([wl(5)]);
    expect(r.confirmed).toEqual([]);
  });

  it('the snapshot sends live entries only (owner 2026-12-09)', () => {
    const r = rig(); r.lists.applyIncoming([wl(5, true), pm(3, 40)]);
    r.deps().onSnapshotNeeded();
    expect(r.recorded).toEqual([[pm(3, 40)]]);
  });

  it('settings from Sync: theme and autoplay go to the settings store, anything else is ignored', async () => {
    const r = rig();
    r.deps().onSettings({ theme: 'light', autoplayNextEpisode: false, appearance: { x: 1 }, subtitles: {} });
    r.deps().onSettings({ theme: 'purple' });
    expect(r.settings.setSettings.mock.calls).toEqual([[{ theme: 'light', autoplayNextEpisode: false }]]);
  });

  it("currentSettings is this TV's theme and autoplay", () => {
    expect(rig({ settings: { theme: 'dark', autoplayNextEpisode: true, vodRefreshHours: 6 } }).deps().currentSettings!()).toEqual({ theme: 'dark', autoplayNextEpisode: true });
    expect(rig().deps().currentSettings!()).toEqual({});
  });

  it('change(): stored, then to Sync; an older change is neither', () => {
    const r = rig();
    r.s.change(pm(5, 10)); r.s.change(pm(4, 99));
    expect(r.recorded).toEqual([[pm(5, 10)]]);
    expect(r.lists.entries('pm')[0].record).toEqual(pm(5, 10));
  });

  it('background: changes go out, then the timers stop; front again: start (pull)', async () => {
    const r = rig();
    r.s.lifecycle('active'); r.s.lifecycle('background');
    await new Promise((res) => setTimeout(res, 0));
    r.s.lifecycle('active');
    expect(r.calls).toEqual(['start', 'flush', 'stop', 'start']);
  });

  it('screens nudge the engine', () => { const r = rig(); r.s.nudge(); expect(r.calls).toEqual(['nudge']); });

  it("accepting a join forgets the TV's old removals first, and joins as 'TV'", async () => {
    const r = rig(); r.lists.applyIncoming([wl(5, true)]);
    await r.s.activateJoin({ key: 'k', computers: [] });
    expect([r.lists.records(), r.calls]).toEqual([[], ['activateJoin:TV']]);
  });

  it('starting a new group (giver) forgets old removals; giving from a group already running keeps them', async () => {
    const fresh = rig({ status: 'off' }); fresh.lists.applyIncoming([wl(5, true)]);
    await fresh.s.joinPayload();
    expect(fresh.lists.records()).toEqual([]);
    const running = rig({ status: 'active' }); running.lists.applyIncoming([wl(5, true)]);
    await running.s.joinPayload();
    expect(running.lists.records()).toEqual([wl(5, true)]);
  });
});
