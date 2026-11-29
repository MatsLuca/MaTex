import { defineConfig } from 'vitest/config';

// Korpus-Suite über .korpus/ (Kopie von ~/Documents, erzeugt mit npm run korpus:kopieren).
export default defineConfig({
  test: { include: ['test/korpus/**/*.test.ts'], environment: 'node', testTimeout: 600_000 },
});
