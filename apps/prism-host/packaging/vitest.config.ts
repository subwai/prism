import { configDefaults, defineConfig } from 'vitest/config';

const INTEGRATION_TESTS = '__tests__/*.integration.test.ts';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          exclude: [...configDefaults.exclude, INTEGRATION_TESTS],
          include: ['__tests__/*.test.ts'],
          name: 'unit',
        },
      },
      {
        test: {
          include: [INTEGRATION_TESTS],
          name: 'integration',
        },
      },
    ],
    slowTestThreshold: 100,
  },
});
