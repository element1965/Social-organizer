import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    // Suites with a database run side by side; on a busy computer the defaults (5 seconds a test,
    // 10 seconds for a suite to copy its database) are not enough
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
