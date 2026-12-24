import { defineTestConfig } from '@prism/vitest-config';
import { mergeConfig } from 'vitest/config';

export default mergeConfig(
  defineTestConfig({ isolated: ['src/mirror/__tests__/mirror-folder.test.ts'] }),
  {
    // The release the build writes in, which tests don't depend on: see `src/version.ts`.
    define: { PRISM_VERSION: JSON.stringify('0.0.0-test') },
  },
);
