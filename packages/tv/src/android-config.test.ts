import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('app data stays on the device', () => {
  it('no cloud backup (allowBackup) and no Android 12+ cloud backup or device-to-device transfer of app files', () => {
    const manifest = read('../android/app/src/main/AndroidManifest.xml');
    expect(manifest).toMatch(/android:allowBackup="false"/);
    expect(manifest).toMatch(/android:dataExtractionRules="@xml\/data_extraction_rules"/);
    const rules = read('../android/app/src/main/res/xml/data_extraction_rules.xml');
    for (const part of ['cloud-backup', 'device-transfer']) expect(rules).toMatch(new RegExp(`<${part}>\\s*<exclude domain="root" path="."\\s*/>`));
  });
});
