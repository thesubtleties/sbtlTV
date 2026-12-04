import { describe, it, expect } from 'vitest';
import { isDataRequest, isDataEvent, VOD_LETTERS, vodLetter } from './data-protocol';

describe('data protocol guards', () => {
  it('accepts a well-formed request envelope', () => {
    expect(isDataRequest({ id: 1, type: 'categories', sourceIds: [] })).toBe(true);
  });
  it('rejects envelopes without a numeric id or a string type', () => {
    expect(isDataRequest({ type: 'categories' })).toBe(false);
    expect(isDataRequest({ id: 'x', type: 'categories' })).toBe(false);
    expect(isDataRequest(null)).toBe(false);
  });
  it('recognises change events', () => {
    expect(isDataEvent({ kind: 'changed', table: 'channels', sourceId: 's1' })).toBe(true);
    expect(isDataEvent({ kind: 'nope' })).toBe(false);
  });
});

describe('vodLetter (the A-Z rail and the paged order agree on it)', () => {
  it('an ASCII letter first is that letter, upper-cased', () => {
    expect(vodLetter('alien')).toBe('A');
    expect(vodLetter('Zodiac')).toBe('Z');
  });
  it('anything else is #', () => {
    for (const name of ['', ' Alien', '12 Angry Men', '[Rec]', 'Élite', 'ırmak', 'Ѕпутник', '日本', '🎬 Night']) expect([name, vodLetter(name)]).toEqual([name, '#']);
  });
  it('the rail letters are # then A-Z', () => {
    expect(VOD_LETTERS).toEqual(['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']);
  });
});
