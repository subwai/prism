import { defineTestConfig } from '@prism/vitest-config';
import { mergeConfig } from 'vitest/config';

// Most of the host's tests start a whole host: its catalog, library, watcher and thumbnails. On a
// busy CI runner, beside every other package's tests, some took 2 to 6 times as long as on a Mac,
// past Vitest's 5 s default, though nothing was stuck.
const HOST_TEST_TIMEOUT_MS = 20_000;

export default mergeConfig(defineTestConfig({ unitTestTimeoutMs: HOST_TEST_TIMEOUT_MS }), {
  // The release the build writes in, which tests don't depend on: see `src/version.ts`.
  define: { PRISM_VERSION: JSON.stringify('0.0.0-test') },
  test: {
    // The packaging scripts' tests, beside them in `packaging/`, outside `src/`.
    projects: [{ test: { include: ['packaging/**/__tests__/*.test.ts'], name: 'packaging' } }],
  },
});
