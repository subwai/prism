import { defineConfig } from 'vitest/config';

// Stands alone, with no shared config, so the package can be copied into another repository.
export default defineConfig({
  test: { include: ['src/**/__tests__/*.test.ts'], isolate: false },
});
