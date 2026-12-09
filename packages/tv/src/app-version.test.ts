import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TV_VERSION } from './app-version';

describe('TV version', () => {
  it('is semver, from package.json (the relay needs x.y.z)', () => {
    expect(TV_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(TV_VERSION).toBe(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  });
  it('Gradle reads the same version', () => {
    expect(readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8')).toMatch(/versionName tvPackage\.version/);
  });
});
