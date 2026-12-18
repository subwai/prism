import { preventSystemSleep, type SystemSleepGuard } from '@prism/fs-native';
import { expect, onTestFinished, test } from 'vitest';

const expectsActiveAssertion = process.platform === 'win32' || process.platform === 'darwin';

/** Acquires a guard and ensures it is released even if a test fails mid-way. */
function acquireGuard(reason: string): SystemSleepGuard {
  const guard = preventSystemSleep(reason);
  onTestFinished(guard.release);
  return guard;
}

test('acquires an OS sleep guard and releases it idempotently', () => {
  const guard = acquireGuard('Prism Host test');
  expect(guard.isActive).toBe(expectsActiveAssertion);

  guard.release();
  expect(guard.isActive).toBe(false);

  guard.release();
  expect(guard.isActive).toBe(false);
});

test('multiple guards stay independent until each one is released', () => {
  const first = acquireGuard('Prism Host indexing');
  const second = acquireGuard('Prism Host client connected');

  expect(first.isActive).toBe(expectsActiveAssertion);
  expect(second.isActive).toBe(expectsActiveAssertion);

  first.release();
  expect(first.isActive).toBe(false);
  expect(second.isActive).toBe(expectsActiveAssertion);

  second.release();
  expect(second.isActive).toBe(false);
});

test('handles empty, whitespace-only, embedded-NUL, and long reasons cleanly', () => {
  for (const reason of ['', '   \t\n  ', 'Prism\0Host', 'x'.repeat(300)]) {
    const guard = acquireGuard(reason);
    expect(guard.isActive).toBe(expectsActiveAssertion);
    guard.release();
    expect(guard.isActive).toBe(false);
  }
});
