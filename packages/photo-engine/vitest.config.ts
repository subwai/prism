import { defineTestConfig } from '@prism/vitest-config';
import { mergeConfig } from 'vitest/config';

export default mergeConfig(defineTestConfig(), {
  test: {
    projects: [
      // The arithmetic of the calibration harness, which lives outside `src/`. Scoring photos is a
      // command of its own, so no test run decodes them.
      { test: { include: ['calibration/__tests__/*.test.ts'], name: 'calibration' } },
    ],
  },
});
