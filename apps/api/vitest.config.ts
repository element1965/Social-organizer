import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    // Suites with a database run side by side; on a busy computer the default 5 seconds is not enough
    testTimeout: 30_000,
  },
});
