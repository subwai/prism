import { defineTestConfig } from '@prism/vitest-config';

export default defineTestConfig({
  isolated: ['src/__tests__/conversions.test.ts', 'src/__tests__/read-first-bytes.test.ts'],
});
