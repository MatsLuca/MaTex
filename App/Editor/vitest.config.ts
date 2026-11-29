import { defineConfig } from 'vitest/config';

// Schnelle Tests (npm test). Die Korpus-Suite läuft getrennt: npm run korpus.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], exclude: ['test/korpus/**', 'node_modules/**'], environment: 'node' },
});
