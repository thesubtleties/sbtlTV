import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { appScreenFile } = require('../screen.js') as { appScreenFile(env: Record<string, string | undefined>): string };

describe('which screen a bundle gets', () => {
  it('the debug screen only with SBTL_DEBUG_SCREEN=1', () => {
    expect(appScreenFile({ SBTL_DEBUG_SCREEN: '1' })).toBe('src/app-screen.debug.ts');
  });
  it('the home screen otherwise (unset, 0, true, anything)', () => {
    for (const v of [undefined, '', '0', 'true', 'yes']) expect(appScreenFile({ SBTL_DEBUG_SCREEN: v })).toBe('src/app-screen.ts');
  });
});
