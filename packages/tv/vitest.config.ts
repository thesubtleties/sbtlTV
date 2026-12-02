import path from 'node:path';
import { defineConfig } from 'vitest/config';
const pkg = (p: string) => path.resolve(__dirname, '..', p);
export default defineConfig({
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
  resolve: { alias: {
    '@sbtltv/core': pkg('core/src/index.ts'),
    '@sbtltv/data/node': pkg('data/src/node/index.ts'),
    '@sbtltv/data': pkg('data/src/index.ts'),
    '@sbtltv/local-adapter': pkg('local-adapter/src/index.ts'),
  } },
});
