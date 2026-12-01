import { expect, test } from 'vitest';
import { wrapJob } from './job';

const deps = (o: { run?: () => Promise<void>; ack?: () => number } = {}) => {
  const steps: string[] = []; const logs: string[] = [];
  const run = wrapJob<string>({
    ensureTemp: () => { steps.push('ensure'); },
    run: async (j) => { steps.push(`run ${j}`); await o.run?.(); },
    ack: () => { steps.push('ack'); return o.ack ? o.ack() : 0; },
    log: (m) => { logs.push(m); },
  });
  return { run, steps, logs };
};

test('the temp folder is recreated before every job, moves confirmed after it', async () => {
  const h = deps(); await h.run('epg'); await h.run('vod');
  expect(h.steps).toEqual(['ensure', 'run epg', 'ack', 'ensure', 'run vod', 'ack']);
  expect(h.logs).toEqual([]);
});
test('a failing job still confirms, and its own error is what the caller sees', async () => {
  const h = deps({ run: async () => { throw new Error('job broke'); }, ack: () => 2 });
  await expect(h.run('vod')).rejects.toThrow('job broke');
  expect(h.steps).toEqual(['ensure', 'run vod', 'ack']);
  expect(h.logs).toEqual(['confirmed 2 TMDB id moves (nothing on the TV to carry)']);
});
test('a failing confirm is logged and neither fails a good job nor hides a bad one', async () => {
  const ok = deps({ ack: () => { throw new Error('locked'); } });
  await ok.run('vod');
  expect(ok.logs).toEqual(['confirming TMDB id moves failed: locked']);
  const bad = deps({ run: async () => { throw new Error('job broke'); }, ack: () => { throw new Error('locked'); } });
  await expect(bad.run('vod')).rejects.toThrow('job broke');
});
