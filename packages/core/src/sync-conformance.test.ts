import { describe, expect, it } from 'vitest';
import { CONFORMANCE_CASES, expectedByRule } from './sync-conformance';

describe('Sync conformance cases', () => {
  it.each(CONFORMANCE_CASES)('$name: the expectation is Sync\'s rule', (c) => {
    expect(expectedByRule(c.steps)).toEqual(c.expect);
  });
});
