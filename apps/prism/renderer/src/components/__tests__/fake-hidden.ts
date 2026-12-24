import { type HiddenFoldersAPI, type HiddenLockStatus, Listeners } from '@prism/shared';

export interface FakeHiddenAPI extends HiddenFoldersAPI {
  /** Pushes a new status to listeners, simulating main-process lock/unlock or OS auto-lock. */
  emitStatus: (next: Partial<HiddenLockStatus>) => void;
  /** Triggers the app menu's "Hidden Folders Settings…" event. */
  emitOpenSettings: () => void;
}

/** Fake `globalThis.app.hidden` implementation for renderer component tests. */
export function fakeHidden(initial: Partial<HiddenLockStatus> = {}): FakeHiddenAPI {
  let code = initial.hasCode ? '1234' : null;
  let storedFolders = [...(initial.hiddenFolders ?? [])];
  let status: HiddenLockStatus = {
    hasCode: Boolean(code),
    hasHiddenFolders: storedFolders.length > 0,
    hiddenFolders: initial.unlocked ? [...storedFolders] : [],
    method: 'system',
    systemAuthAvailable: true,
    systemAuthLabel: 'Touch ID or Mac Password',
    unlocked: false,
    ...initial,
  };
  const statusListeners = new Listeners<HiddenLockStatus>();
  const settingsListeners = new Listeners();

  function publish() {
    status = {
      ...status,
      hasCode: Boolean(code),
      hasHiddenFolders: storedFolders.length > 0,
      hiddenFolders: status.unlocked ? [...storedFolders] : [],
    };
    statusListeners.tell(status);
  }

  return {
    emitOpenSettings() {
      settingsListeners.tell();
    },
    emitStatus(next) {
      if (next.hiddenFolders !== undefined) {
        storedFolders = [...next.hiddenFolders];
      }
      status = { ...status, ...next };
      publish();
    },
    getStatus: () => Promise.resolve(status),
    lock() {
      status = { ...status, unlocked: false };
      publish();
      return Promise.resolve();
    },
    onOpenSettings: (listener) => settingsListeners.add(listener),
    onStatusChange: (listener) => statusListeners.add(listener),
    setFolderHidden(folderId, hidden) {
      if (hidden && status.method === 'code' && !code) {
        return Promise.resolve({ kind: 'needsCode' });
      }
      const next = new Set(storedFolders);
      if (hidden) {
        next.add(folderId);
      } else {
        next.delete(folderId);
      }
      storedFolders = [...next].toSorted();
      publish();
      return Promise.resolve({ kind: 'updated', status });
    },
    unlock(enteredCode) {
      if (status.method === 'code' && (!code || enteredCode !== code)) {
        return Promise.resolve({ error: 'Incorrect code.', kind: 'failed' });
      }
      status = { ...status, unlocked: true };
      publish();
      return Promise.resolve({ kind: 'unlocked' });
    },
    updateSettings(input) {
      if (status.method === 'code' && code && input.currentCode !== code) {
        return Promise.resolve({ error: 'Incorrect code.', kind: 'failed' });
      }
      if (input.newCode !== undefined) {
        code = input.newCode;
      }
      status = { ...status, method: input.method };
      publish();
      return Promise.resolve({ kind: 'saved', status });
    },
  };
}
