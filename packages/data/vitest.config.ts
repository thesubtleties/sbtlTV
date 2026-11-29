import { defineConfig } from 'vitest/config';
// Many tests build real SQLite files and gzip/serve them over 127.0.0.1; on a slow Windows CI runner (antivirus on every
// temp file) they take 1-5 s each, so 5 s is too tight. A hang still fails, at 20 s.
export default defineConfig({ test: { setupFiles: ['./test/setup.ts'], environment: 'node', testTimeout: 20_000 } });
