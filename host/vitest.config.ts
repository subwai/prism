import { defineTestConfig } from '@prism/vitest-config';
import { mergeConfig } from 'vitest/config';

export default mergeConfig(defineTestConfig(), {
  // The release the build writes in, which tests don't depend on: see `src/version.ts`.
  define: { PRISM_VERSION: JSON.stringify('0.0.0-test') },
  test: {
    // The packaging scripts' tests, beside them in `packaging/`, outside `src/`.
    projects: [{ test: { include: ['packaging/**/__tests__/*.test.ts'], name: 'packaging' } }],
  },
});
