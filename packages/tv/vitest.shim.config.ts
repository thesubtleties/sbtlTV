import path from 'node:path';
import { defineConfig } from 'vitest/config';
// The relay protocol with the TV's node:crypto shim (src/shims) in place of Node's; `crypto` stays Node's own. The
// mailbox files are inlined (transformed) so the alias reaches their imports instead of Node loading them directly.
export default defineConfig({
  test: { include: ['src/**/*.shimtest.ts'], setupFiles: ['src/shims/tv-buffer.shimsetup.ts'], environment: 'node', server: { deps: { inline: [/packages\/mailbox\//] } } },
  resolve: { alias: [{ find: /^node:crypto$/, replacement: path.resolve(__dirname, 'src/shims/node-crypto.vitest.ts') }] },
});
