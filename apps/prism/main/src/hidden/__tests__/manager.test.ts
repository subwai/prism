import { HiddenFoldersManager } from '#hidden/manager';
import { createHiddenStore, type HiddenStore } from '#hidden/store';
import type { SystemAuthenticator } from '#hidden/system-auth';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

function createTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-hidden-'));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

function fakeAuth(overrides: Partial<SystemAuthenticator> = {}): SystemAuthenticator {
  return {
    authenticate: vi.fn(() => Promise.resolve({ authenticated: true, cancelled: false })),
    isAvailable: () => true,
    label: () => 'Touch ID or Mac Password',
    ...overrides,
  };
}

describe('HiddenFoldersManager', () => {
  test('starts locked, hides folder IDs while locked, and reveals them after system unlock', async () => {
    const dir = createTempDir();
    const auth = fakeAuth();
    const manager = new HiddenFoldersManager({ auth, store: createHiddenStore(() => dir) });

    const initial = await manager.getStatus('/lib');
    expect(initial.unlocked).toBe(false);
    expect(initial.method).toBe('system');
    expect(initial.hasHiddenFolders).toBe(false);
    expect(initial.hiddenFolders).toEqual([]);

    // Hiding a folder works while locked with system auth, and never leaks its ID in status.
    const hidden = await manager.setFolderHidden('/lib', '2024/Private', true);
    expect(hidden.kind).toBe('updated');
    if (hidden.kind === 'updated') {
      expect(hidden.status.hasHiddenFolders).toBe(true);
      expect(hidden.status.hiddenFolders).toEqual([]);
    }
    expect(manager.isEntryHidden('/lib', '2024/Private/photo.jpg')).toBe(true);
    expect(manager.excludedFoldersFor('/lib')).toEqual(['2024/Private']);

    // Cannot unhide while locked.
    const unhideLocked = await manager.setFolderHidden('/lib', '2024/Private', false);
    expect(unhideLocked.kind).toBe('failed');

    // Unlock via system auth reveals hiddenFolders and clears exclusions.
    const unlocked = await manager.unlock();
    expect(unlocked).toEqual({ kind: 'unlocked' });
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    expect(manager.isEntryHidden('/lib', '2024/Private/photo.jpg')).toBe(false);
    expect(manager.excludedFoldersFor('/lib')).toEqual([]);
    expect((await manager.getStatus('/lib')).hiddenFolders).toEqual(['2024/Private']);

    // Locking hides again and clears hiddenFolders from status.
    await manager.lock();
    expect(manager.isEntryHidden('/lib', '2024/Private/photo.jpg')).toBe(true);
    expect((await manager.getStatus('/lib')).hiddenFolders).toEqual([]);
  });

  test('defaults to preset code when system auth is unavailable and requires a code before hiding', async () => {
    const dir = createTempDir();
    const auth = fakeAuth({ isAvailable: () => false });
    let now = 10_000;
    const manager = new HiddenFoldersManager({
      auth,
      now: () => now,
      store: createHiddenStore(() => dir),
    });

    expect((await manager.getStatus('/lib')).method).toBe('code');
    expect(await manager.setFolderHidden('/lib', 'Secret', true)).toEqual({ kind: 'needsCode' });

    // Set initial preset code (no prior protection, so no currentCode required).
    const saved = await manager.updateSettings('/lib', { method: 'code', newCode: '9876' });
    expect(saved.kind).toBe('saved');

    // Now hiding succeeds.
    expect((await manager.setFolderHidden('/lib', 'Secret', true)).kind).toBe('updated');

    // Wrong code fails, right code unlocks.
    const wrong = await manager.unlock('0000');
    expect(wrong.kind).toBe('failed');
    expect(await manager.unlock('9876')).toEqual({ kind: 'unlocked' });

    // Persisted across restart: a fresh manager starts locked and still recognizes Secret + code.
    const restarted = new HiddenFoldersManager({
      auth,
      now: () => now,
      store: createHiddenStore(() => dir),
    });
    const status = await restarted.getStatus('/lib');
    expect(status.unlocked).toBe(false);
    expect(status.hasHiddenFolders).toBe(true);
    expect(status.hiddenFolders).toEqual([]);
    expect(restarted.isEntryHidden('/lib', 'Secret/a.jpg')).toBe(true);
    expect(await restarted.unlock('9876')).toEqual({ kind: 'unlocked' });
    now += 1000;
  });

  test('requires current method verification before changing unlock method or code', async () => {
    const dir = createTempDir();
    const authenticate = vi
      .fn<SystemAuthenticator['authenticate']>()
      .mockResolvedValueOnce({ authenticated: false, cancelled: true })
      .mockResolvedValueOnce({ authenticated: true, cancelled: false });
    const manager = new HiddenFoldersManager({
      auth: fakeAuth({ authenticate }),
      store: createHiddenStore(() => dir),
    });
    await manager.setFolderHidden('/lib', 'Private', true);

    // Switching from system -> code while folders are hidden triggers system auth; cancel blocks it.
    expect(await manager.updateSettings('/lib', { method: 'code', newCode: '4321' })).toEqual({
      kind: 'cancelled',
    });

    // Approving system auth succeeds and switches to code.
    const switched = await manager.updateSettings('/lib', { method: 'code', newCode: '4321' });
    expect(switched.kind).toBe('saved');

    // Switching back from code -> system requires the current code.
    const missingCode = await manager.updateSettings('/lib', { method: 'system' });
    expect(missingCode.kind).toBe('failed');
    const backToSystem = await manager.updateSettings('/lib', {
      currentCode: '4321',
      method: 'system',
    });
    expect(backToSystem.kind).toBe('saved');
  });

  test('tracks folder renames inside Prism and rejects hiding the library root', async () => {
    const dir = createTempDir();
    const manager = new HiddenFoldersManager({
      auth: fakeAuth(),
      store: createHiddenStore(() => dir),
    });
    expect((await manager.setFolderHidden('/lib', '.', true)).kind).toBe('failed');
    await manager.setFolderHidden('/lib', '2024/Private', true);
    await manager.renameFolder('/lib', '2024', 'Archive');
    expect(manager.excludedFoldersFor('/lib')).toEqual(['Archive/Private']);
  });

  test('propagates corrupt hidden-folders.json errors and never overwrites the file on disk', async () => {
    const dir = createTempDir();
    const foldersFile = path.join(dir, 'hidden-folders.json');
    const corruptContent = '{"version":1,"libraries":';
    writeFileSync(foldersFile, corruptContent, 'utf8');

    const manager = new HiddenFoldersManager({
      auth: fakeAuth(),
      store: createHiddenStore(() => dir),
    });

    await expect(manager.getStatus('/lib')).rejects.toThrow(SyntaxError);
    await expect(manager.setFolderHidden('/lib', 'NewSecret', true)).rejects.toThrow(SyntaxError);
    expect(readFileSync(foldersFile, 'utf8')).toBe(corruptContent);
  });

  test('retries loading on the next call after a transient store error and preserves hidden folders', async () => {
    let failReads = true;
    const busyError = Object.assign(new Error('file busy'), { code: 'EBUSY' });
    const writeFolders = vi.fn<HiddenStore['writeFolders']>(() => Promise.resolve());
    const store: HiddenStore = {
      readConfig: vi.fn(() => Promise.resolve({ method: 'system' as const })),
      readFolders: vi.fn(() => {
        if (failReads) {
          return Promise.reject(busyError);
        }
        return Promise.resolve({ '/lib': ['Private'] });
      }),
      writeConfig: vi.fn(() => Promise.resolve()),
      writeFolders,
      written: () => Promise.resolve(),
    };

    const manager = new HiddenFoldersManager({ auth: fakeAuth(), store });

    // First load fails with EBUSY and refuses writes instead of wiping persisted state.
    await expect(manager.getStatus('/lib')).rejects.toThrow('file busy');
    await expect(manager.setFolderHidden('/lib', 'Other', true)).rejects.toThrow('file busy');
    expect(writeFolders).not.toHaveBeenCalled();

    // Once the transient error clears, the next call retries and loads the real hidden folders.
    failReads = false;
    const status = await manager.getStatus('/lib');
    expect(status.hasHiddenFolders).toBe(true);
    expect(manager.excludedFoldersFor('/lib')).toEqual(['Private']);

    // A subsequent hide merges with the loaded list rather than replacing it.
    await manager.setFolderHidden('/lib', 'Other', true);
    expect(writeFolders).toHaveBeenCalledWith({ '/lib': ['Other', 'Private'] });
  });
});
