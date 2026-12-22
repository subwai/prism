import { defineTestConfig } from '@prism/vitest-config';
import { mergeConfig } from 'vitest/config';

export default mergeConfig(defineTestConfig(), {
  // Matches `apps/prism-host/service/vitest.config.ts` so loopback host tests resolve `PRISM_VERSION`.
  define: { PRISM_VERSION: JSON.stringify('0.0.0-test') },
});
