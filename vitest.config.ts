import { defineConfig } from 'vitest/config';

// Runs every package's tests, end-to-end tests included, as one Vitest run or UI.
export default defineConfig({
  test: {
    projects: [
      'apps/prism/*',
      'apps/prism-host/packaging',
      'apps/prism-host/server',
      'apps/prism-host/tray/*',
      'packages/*',
      'e2e',
    ],
  },
});
