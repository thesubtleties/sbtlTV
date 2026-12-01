import type { Files } from '@sbtltv/data';
import type { SbtlNative } from '../native/sbtl-native';

// The Files contract over the sbtl-native module (packages/data/src/platform.ts).
export function rnFiles(native: SbtlNative): Files {
  return {
    join: (...parts) => parts.join('/').replace(/\/+/g, '/'),
    dirname: (p) => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); },
    basename: (p) => p.slice(p.lastIndexOf('/') + 1),
    exists: (p) => native.exists(p),
    list: (dir) => native.list(dir),
    remove: (p) => native.remove(p),
    removeAsync: (p) => native.removeAsync(p),
    size: (p) => native.size(p),
    readHead: (p, bytes) => native.readHead(p, bytes),
    // Decoded natively (Utf8Decoder: whole characters per chunk, TextDecoder's replacement rules).
    readText: (p, chunkBytes) => native.readText(p, chunkBytes),
    rename: (from, to) => native.rename(from, to),
    sha256: (p) => native.sha256File(p),
  };
}
