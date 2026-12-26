import { fakeHidden } from '#components/__tests__/fake-hidden';
import { type HiddenLockTransition, onHiddenLockTransition } from '#data/hidden/hidden-store';
import type { AppAPI } from '@prism/shared';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

function installHidden(initial?: Parameters<typeof fakeHidden>[0]) {
  const originalApp = globalThis.app;
  const hidden = fakeHidden(initial);
  globalThis.app = { hidden } as unknown as AppAPI;
  onTestFinished(() => {
    globalThis.app = originalApp;
  });
  return hidden;
}

describe('hidden-store lock transitions', () => {
  test('emits unlock and lock transitions carrying the last known hidden folders', async () => {
    const hidden = installHidden({
      hasHiddenFolders: true,
      hiddenFolders: ['Trips'],
      unlocked: false,
    });
    const transitions: HiddenLockTransition[] = [];
    const stop = onHiddenLockTransition((transition) => transitions.push(transition));

    await hidden.unlock();
    expect(transitions).toEqual([{ kind: 'unlocked' }]);

    // Changing hidden folders while staying unlocked updates remembered IDs without emitting.
    await hidden.setFolderHidden('Private', true);
    expect(transitions).toEqual([{ kind: 'unlocked' }]);

    // Locking strips hiddenFolders from main's status, so the transition carries remembered IDs.
    hidden.emitStatus({ unlocked: false });
    expect(transitions).toEqual([
      { kind: 'unlocked' },
      { hiddenFolders: ['Private', 'Trips'], kind: 'locked' },
    ]);

    stop();
  });

  test('ignores status updates and late getStatus() resolution after unsubscribing', async () => {
    const hidden = installHidden({ hiddenFolders: ['Trips'], unlocked: true });
    const unlockedStatus = await hidden.getStatus();
    const pending = Promise.withResolvers<typeof unlockedStatus>();
    hidden.getStatus = vi.fn(() => pending.promise);

    const listener = vi.fn();
    onHiddenLockTransition(listener)();

    pending.resolve(unlockedStatus);
    await Promise.resolve();
    hidden.emitStatus({ unlocked: false });
    expect(listener).not.toHaveBeenCalled();
  });
});
