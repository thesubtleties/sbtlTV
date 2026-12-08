// The store on the device: files in the app's private documents (excluded from backups), the Keystore vault.
import { native } from '../native/sbtl-native';
import { openSettingsStore } from './store';
import type { SettingsStore, StoreFiles, Vault } from './types';

const files: StoreFiles = {
  async read(p) {
    if (!native.exists(p)) return null;
    let t = '';
    for await (const c of native.readText(p, 65536)) t += c;
    return t;
  },
  // Written beside and synced to storage, then renamed over (a POSIX rename replaces the old file in one step): a power
  // cut leaves the old file or the new one, never a cut-short one
  async writeAtomic(p, text) { const tmp = `${p}.tmp`; native.writeTextDurable(tmp, text); await native.rename(tmp, p); },
};
const vault: Vault = { seal: (t) => native.sealSecret(t), open: (s) => native.openSecret(s), reset: () => native.resetSecretKey() };

let opened: Promise<SettingsStore> | null = null;
/** One store per app; a failed open is tried again on the next call. */
export function getSettingsStore(): Promise<SettingsStore> {
  if (!opened) {
    const dir = `${native.dirs().document}/settings`;
    native.mkdirs(dir);
    opened = openSettingsStore({ files, vault, dir, newId: () => native.uuid() });
    opened.catch(() => { opened = null; });
  }
  return opened;
}
