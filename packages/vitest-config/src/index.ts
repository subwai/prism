import { commands } from './commands.ts';
import { uncachedGlobs } from './uncached-globs.ts';
import { playwright } from '@vitest/browser-playwright';
import {
  configDefaults,
  defineConfig,
  type TestProjectInlineConfiguration,
  type ViteUserConfig,
} from 'vitest/config';

interface Suites {
  /** Adds the component suite, with the Vite plugins its components need, such as Tailwind. */
  component?: { plugins?: ViteUserConfig['plugins'] };
  /** Extra Vite plugins for the Node unit suites. */
  unit?: { plugins?: ViteUserConfig['plugins'] };
  /**
   * Unit test files that mock modules with `vi.mock` and must run with module isolation on so
   * their mocks do not leak into other files sharing a worker.
   */
  isolated?: string[];
}

/** Integration tests: the few that check a real program or the system, such as ffmpeg. */
const INTEGRATION_TESTS = 'src/**/__tests__/*.integration.test.ts';

/**
 * Every unit test should finish in this many milliseconds. Vitest prints the time of any test
 * that takes longer, in yellow, so a slow one shows in every run. Vitest takes the threshold for
 * a whole run, not a project, so packages with component tests, which take longer by nature,
 * keep its default of 300 ms.
 */
const SLOW_UNIT_TEST_MS = 100;

/**
 * A package's test suites, in its `__tests__` directories: unit tests, `*.test.ts`, in Node;
 * integration tests, `*.integration.test.ts`, in Node too, for the few that need a real program
 * or the system's own behaviour; and with `component`, component tests, `*.test.tsx`, which
 * render in Chromium for the layout, observers and scrolling that a simulated DOM lacks. Unit
 * tests share each worker's module graph (`isolate: false`) so workspace packages aren't
 * re-evaluated for every file; files that use `vi.mock` go in `isolated` so they keep a fresh
 * module graph of their own. Chromium runs headless, so a run never takes over the screen; a
 * package with component tests has its `test` task depend on `@prism/vitest-config#browsers`,
 * which installs it. The component suite also has the commands in `./browser.ts`, such as
 * `mouse`.
 */
export function defineTestConfig({ component, isolated = [], unit }: Suites = {}) {
  const unitPlugins = [uncachedGlobs(), ...(unit?.plugins ?? [])];
  const projects: TestProjectInlineConfiguration[] = [
    {
      plugins: unitPlugins,
      test: {
        exclude: [...configDefaults.exclude, INTEGRATION_TESTS, ...isolated],
        include: ['src/**/__tests__/*.test.ts'],
        // Reusing each worker's evaluated module graph avoids re-importing heavy workspace
        // barrels once per file (30-50% of unit test time on CI).
        isolate: false,
        name: 'unit',
      },
    },
    {
      plugins: unitPlugins,
      test: {
        include: [INTEGRATION_TESTS],
        isolate: false,
        name: 'integration',
      },
    },
  ];
  if (isolated.length > 0) {
    projects.push({
      plugins: unitPlugins,
      test: {
        include: isolated,
        isolate: true,
        name: 'unit-isolated',
      },
    });
  }
  if (component) {
    projects.push({
      plugins: [uncachedGlobs(), ...(component.plugins ?? [])],
      test: {
        browser: {
          commands,
          // Saves serving dependencies' source maps to every page. Errors from dependencies are
          // still mapped to their source; only stepping into them in the devtools is not.
          dependencySourcemaps: false,
          enabled: true,
          headless: true,
          instances: [{ browser: 'chromium' }],
          provider: playwright(),
        },
        // How long `expect.element` and `expect.poll` wait, which they only use up when a check
        // fails or the page is slow, as a file's first test is on a busy CI runner.
        // Playwright's own default, rather than Vitest's 1 s.
        expect: { poll: { timeout: 5000 } },
        include: ['src/**/__tests__/*.test.tsx'],
        name: 'component',
      },
    });
  }
  return defineConfig({
    test: {
      // React Router skips a view transition that a navigation overtakes, and leaves the
      // promise that then rejects unhandled, which would fail the run. In the app it is only
      // logged. Vitest reads this from the root, not from a project.
      onUnhandledError: (error) =>
        !(error.name === 'AbortError' && error.message.startsWith('Transition was skipped')),
      projects,
      slowTestThreshold: component ? undefined : SLOW_UNIT_TEST_MS,
    },
  });
}
