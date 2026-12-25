import { fakeHidden } from '#components/__tests__/fake-hidden';
import { type HiddenLockTransition, onHiddenLockTransition } from '#data/hidden/hidden-store';
import type { AppAPI } from '@prism/shared';
import { afterEach, describe, expect, test, vi } from 'vitest';

const originalApp = globalThis.app;

afterEach(() => {
  globalThis.app = originalApp;
});

function installHidden(hidden: ReturnType<typeof fakeHidden>) {
  globalThis.app = { hidden } as unknown as AppAPI;
}

describe('hidden-store lock transitions', () => {
  test('emits unlock and lock transitions carrying the last known hidden folders', async () => {
    const hidden = fakeHidden({
      hasHiddenFolders: true,
      hiddenFolders: ['Trips'],
      unlocked: false,
    });
    installHidden(hidden);

    const transitions: HiddenLockTransition[] = [];
    const stop = onHiddenLockTransition((transition) => transitions.push(transition));

    // Unlocking emits an unlock transition and begins tracking hidden folders.
    await hidden.unlock();
    expect(transitions).toEqual([{ kind: 'unlocked' }]);

    // Changing hidden folders while staying unlocked updates the remembered set without firing
    // a lock/unlock transition.
    await hidden.setFolderHidden('Private', true);
    expect(transitions).toEqual([{ kind: 'unlocked' }]);

    // Locking strips hiddenFolders from main's status, so the transition carries the remembered IDs.
    hidden.emitStatus({ unlocked: false });
    expect(transitions).toEqual([
      { kind: 'unlocked' },
      { hiddenFolders: ['Private', 'Trips'], kind: 'locked' },
    ]);

    stop();
  });

  test('ignores status updates and late getStatus() resolution after unsubscribing', async () => {
    const hidden = fakeHidden({ hiddenFolders: ['Trips'], unlocked: true });
    const unlockedStatus = await hidden.getStatus();
    const pending = Promise.withResolvers<typeof unlockedStatus>();
    hidden.getStatus = vi.fn(() => pending.promise);
    installHidden(hidden);

    const listener = vi.fn();
    const stop = onHiddenLockTransition(listener);
    stop();

    pending.resolve(unlockedStatus);
    await Promise.resolve();
    hidden.emitStatus({ unlocked: false });
    expect(listener).not.toHaveBeenCalled();
  });
});
