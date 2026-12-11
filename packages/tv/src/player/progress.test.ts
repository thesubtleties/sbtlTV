import { describe, expect, it } from 'vitest';
import { isDone, resumeFrom, resumeSettled } from './progress';

describe('progress rules (desktop)', () => {
  it('done at 90%', () => { expect(isDone(89, 100)).toBe(false); expect(isDone(89.6, 100)).toBe(true); expect(isDone(5, 0)).toBe(false); });
  it('settled once near the target or past 20 s', () => {
    expect(resumeSettled(0, null)).toBe(true); expect(resumeSettled(3, 600)).toBe(false); expect(resumeSettled(596, 600)).toBe(true); expect(resumeSettled(21, 600)).toBe(true);
  });
  it('a done title or one under 10 s starts from 0 (desktop)', () => {
    expect(resumeFrom(null)).toBe(0); expect(resumeFrom({ pos: 9, done: false })).toBe(0); expect(resumeFrom({ pos: 10, done: false })).toBe(10); expect(resumeFrom({ pos: 950, done: true })).toBe(0); expect(resumeFrom({ pos: 600, done: false })).toBe(600);
  });
});
