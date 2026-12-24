import { configDefaults, defineConfig } from 'vitest/config';

const INTEGRATION_TESTS = 'src/**/__tests__/*.integration.test.ts';

// Stands alone, with no shared config, so the package can be copied into another repository.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          exclude: [...configDefaults.exclude, INTEGRATION_TESTS],
          include: ['src/**/__tests__/*.test.ts'],
          isolate: false,
          name: 'unit',
        },
      },
      {
        test: {
          include: [INTEGRATION_TESTS],
          isolate: false,
          name: 'integration',
        },
      },
    ],
  },
});
