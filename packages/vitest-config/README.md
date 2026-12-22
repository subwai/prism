# @prism/vitest-config

The Vitest setup every package's tests share. A package's `vitest.config.ts` calls
`defineTestConfig()`, and the tests in its `__tests__` folders run as these suites:

- **unit tests**, `*.test.ts`, in Node, sharing each worker's module graph (`isolate: false`);
  pass `isolated` for files that use `vi.mock` so they run in their own isolated project. Vitest
  prints the time of any that takes over 100 ms, in packages without component tests;
- **integration tests**, `*.integration.test.ts`, in Node as a project of their own, for the few
  checks that need a real program or the system;
- **component tests**, `*.test.tsx`, in headless Chromium through Vitest Browser Mode, when the
  config passes `component`. They get the commands in `@prism/vitest-config/browser` to drive
  the page as a person would.

`src/` holds the suites and the browser commands, and a Vite plugin that keeps Vitest's cache
from going stale for modules that use `import.meta.glob`. A package with component tests has its `test` task depend on this package's
`browsers` task, which installs Chromium. AGENTS.md's [Tests](../../AGENTS.md#tests) says which
kind of test to write.
