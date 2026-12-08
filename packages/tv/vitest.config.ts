import path from 'node:path';
import { defineConfig } from 'vitest/config';
const pkg = (p: string) => path.resolve(__dirname, '..', p);
export default defineConfig({
  // *.relaytest.ts: run against the real relay app; left out of the TV typecheck (the relay's server code is typed for
  // Node, and packages/mailbox typechecks it itself).
  test: { include: ['src/**/*.test.ts', 'src/**/*.relaytest.ts'], environment: 'node' },
  resolve: { alias: [
    { find: '@sbtltv/core', replacement: pkg('core/src/index.ts') },
    { find: '@sbtltv/data/node', replacement: pkg('data/src/node/index.ts') },
    { find: '@sbtltv/data', replacement: pkg('data/src/index.ts') },
    { find: '@sbtltv/local-adapter', replacement: pkg('local-adapter/src/index.ts') },
    { find: '@sbtltv/mailbox/eff-wordlist', replacement: pkg('mailbox/src/protocol/eff-wordlist.ts') },
    { find: /^@sbtltv\/mailbox\/(.*)$/, replacement: `${pkg('mailbox/src')}/$1` },
  ] },
});
