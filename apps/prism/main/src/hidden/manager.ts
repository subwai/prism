import { CodeAttemptLimiter, hashPresetCode, validatePresetCode } from '#hidden/code-hash';
import type { HiddenStore, StoredHiddenConfig } from '#hidden/store';
import type { SystemAuthenticator } from '#hidden/system-auth';
import { verifyUnlockMethod } from '#hidden/verify';
import {
  type HiddenLockStatus,
  type HiddenSettingsResult,
  type HiddenUnlockResult,
  isInsideLibrary,
  isPathHidden,
  LIBRARY_FOLDER_ID,
  Listeners,
  OneAfterAnother,
  renameHiddenFolders,
  type SetFolderHiddenResult,
  type UpdateHiddenSettingsInput,
} from '@prism/shared';

/** Event emitted whenever unlock state, settings, or a library's hidden list changes. */
export type HiddenChangeEvent =
  | { kind: 'lockChanged'; unlocked: boolean }
  | { kind: 'foldersChanged'; storageKey: string }
  | { kind: 'settingsChanged' };

export interface HiddenManagerOptions {
  store: HiddenStore;
  auth: SystemAuthenticator;
  now?: () => number;
}

/**
 * Single source of truth for hidden folders and unlock state in the main process.
 *
 * Always starts locked (`unlocked = false`) on launch. While locked, hidden folder IDs are never
 * exposed in `HiddenLockStatus` so the renderer cannot learn hidden folder names or paths.
 */
export class HiddenFoldersManager {
  readonly #store: HiddenStore;
  readonly #auth: SystemAuthenticator;
  readonly #now: () => number;
  readonly #limiter = new CodeAttemptLimiter();
  readonly #listeners = new Listeners<HiddenChangeEvent>();
  readonly #ops = new OneAfterAnother();

  #loaded: Promise<void> | null = null;
  #unlocked = false;
  #config: StoredHiddenConfig | null = null;
  #folders = new Map<string, string[]>();

  constructor({ store, auth, now = () => Date.now() }: HiddenManagerOptions) {
    this.#store = store;
    this.#auth = auth;
    this.#now = now;
  }

  /** Loads persisted config and hidden folder lists from disk once. */
  ensureLoaded(): Promise<void> {
    this.#loaded ??= (async () => {
      const [config, libraries] = await Promise.all([
        this.#store.readConfig(),
        this.#store.readFolders(),
      ]);
      const defaultMethod = this.#auth.isAvailable() ? 'system' : 'code';
      this.#config = config ?? { method: defaultMethod };
      this.#folders = new Map(Object.entries(libraries));
    })().catch((error: unknown) => {
      // Read again on the next call rather than poisoning the session after a transient error.
      this.#loaded = null;
      throw error;
    });
    return this.#loaded;
  }

  /** Subscribes to lock, folder, and settings changes. */
  onChange(listener: (event: HiddenChangeEvent) => void): () => void {
    return this.#listeners.add(listener);
  }

  /** Whether hidden folders are currently unlocked in this app session. */
  isUnlocked(): boolean {
    return this.#unlocked;
  }

  /** Folders excluded from window-facing reads for `storageKey`: empty while unlocked. */
  excludedFoldersFor(storageKey: string): string[] {
    if (this.#unlocked) {
      return [];
    }
    return [...(this.#folders.get(storageKey) ?? [])];
  }

  /** Whether `entryId` in `storageKey` is currently hidden and locked. */
  isEntryHidden(storageKey: string, entryId: string): boolean {
    if (this.#unlocked) {
      return false;
    }
    const list = this.#folders.get(storageKey);
    return list !== undefined && list.length > 0 && isPathHidden(new Set(list), entryId);
  }

  /** Whether `folderId` is explicitly marked hidden in `storageKey` (used for menu labels). */
  isFolderDirectlyHidden(storageKey: string, folderId: string): boolean {
    return (this.#folders.get(storageKey) ?? []).includes(folderId);
  }

  /** Current status tailored for `storageKey`; `hiddenFolders` is always empty while locked. */
  async getStatus(storageKey: string | null): Promise<HiddenLockStatus> {
    await this.ensureLoaded();
    return this.#statusNow(storageKey);
  }

  /** Unlocks hidden folders using the active method (system auth or preset code). */
  unlock(code?: string): Promise<HiddenUnlockResult> {
    return this.#ops.run(async () => {
      await this.ensureLoaded();
      if (this.#unlocked) {
        return { kind: 'unlocked' };
      }
      const verified = await verifyUnlockMethod({
        auth: this.#auth,
        code,
        config: this.#currentConfig(),
        limiter: this.#limiter,
        now: this.#now,
        reason: 'Unlock hidden folders in Prism',
      });
      if (verified.kind !== 'verified') {
        return verified;
      }
      this.#unlocked = true;
      this.#listeners.tell({ kind: 'lockChanged', unlocked: true });
      return { kind: 'unlocked' };
    });
  }

  /** Locks hidden folders immediately across every window and worker. */
  lock(): Promise<void> {
    return this.#ops.run(async () => {
      await this.ensureLoaded();
      if (!this.#unlocked) {
        return;
      }
      this.#unlocked = false;
      this.#listeners.tell({ kind: 'lockChanged', unlocked: false });
    });
  }

  /** Marks `folderId` hidden or unhidden in `storageKey`. */
  setFolderHidden(
    storageKey: string,
    folderId: string,
    hidden: boolean,
  ): Promise<SetFolderHiddenResult> {
    return this.#ops.run(async () => {
      await this.ensureLoaded();
      if (folderId === LIBRARY_FOLDER_ID || !isInsideLibrary(folderId)) {
        return { error: 'This folder cannot be hidden.', kind: 'failed' };
      }
      if (!hidden && !this.#unlocked) {
        return { error: 'Unlock hidden folders before unhiding a folder.', kind: 'failed' };
      }
      const config = this.#currentConfig();
      if (hidden && config.method === 'code' && !config.codeHash) {
        return { kind: 'needsCode' };
      }
      const current = new Set(this.#folders.get(storageKey));
      const had = current.has(folderId);
      if (hidden) {
        current.add(folderId);
      } else {
        current.delete(folderId);
      }
      if (had !== hidden) {
        await this.#persistLibraryFolders(storageKey, [...current].toSorted());
        this.#listeners.tell({ kind: 'foldersChanged', storageKey });
      }
      return { kind: 'updated', status: this.#statusNow(storageKey) };
    });
  }

  /** Keeps hidden markings aligned when a folder or ancestor is renamed inside Prism. */
  renameFolder(storageKey: string, from: string, to: string): Promise<void> {
    return this.#ops.run(async () => {
      await this.ensureLoaded();
      const existing = this.#folders.get(storageKey);
      if (!existing || existing.length === 0) {
        return;
      }
      const updated = renameHiddenFolders(existing, from, to);
      const changed =
        updated.length !== existing.length || updated.some((id, index) => id !== existing[index]);
      if (!changed) {
        return;
      }
      await this.#persistLibraryFolders(storageKey, updated);
      this.#listeners.tell({ kind: 'foldersChanged', storageKey });
    });
  }

  /**
   * Updates the active unlock method and/or preset code. Whenever a code is already configured or
   * any library has hidden folders, verifies with the current active method first.
   */
  updateSettings(
    storageKey: string | null,
    input: UpdateHiddenSettingsInput,
  ): Promise<HiddenSettingsResult> {
    return this.#ops.run(async () => {
      await this.ensureLoaded();
      const current = this.#currentConfig();
      if (input.method === 'system' && !this.#auth.isAvailable()) {
        return {
          error: 'System authentication is not available on this computer.',
          kind: 'failed',
        };
      }
      if (input.newCode !== undefined) {
        const problem = validatePresetCode(input.newCode);
        if (problem) {
          return { error: problem, kind: 'failed' };
        }
      } else if (input.method === 'code' && !current.codeHash) {
        return { error: 'Set a preset code to use code unlock.', kind: 'failed' };
      }

      const needsVerification = Boolean(current.codeHash) || this.#hasAnyHiddenFolders();
      if (needsVerification) {
        const verified = await verifyUnlockMethod({
          auth: this.#auth,
          code: input.currentCode,
          config: current,
          limiter: this.#limiter,
          now: this.#now,
          reason: 'Change hidden folders unlock settings in Prism',
        });
        if (verified.kind !== 'verified') {
          return verified;
        }
      }

      const codeHash =
        input.newCode === undefined ? current.codeHash : await hashPresetCode(input.newCode);
      const nextConfig: StoredHiddenConfig = codeHash
        ? { codeHash, method: input.method }
        : { method: input.method };
      await this.#store.writeConfig(nextConfig);
      this.#config = nextConfig;
      this.#listeners.tell({ kind: 'settingsChanged' });
      return { kind: 'saved', status: this.#statusNow(storageKey) };
    });
  }

  /** Waits for any pending disk writes before quitting. */
  written(): Promise<unknown> {
    return this.#store.written();
  }

  #currentConfig(): StoredHiddenConfig {
    return this.#config ?? { method: this.#auth.isAvailable() ? 'system' : 'code' };
  }

  #hasAnyHiddenFolders(): boolean {
    for (const list of this.#folders.values()) {
      if (list.length > 0) {
        return true;
      }
    }
    return false;
  }

  async #persistLibraryFolders(storageKey: string, folders: string[]): Promise<void> {
    const next = new Map(this.#folders);
    if (folders.length === 0) {
      next.delete(storageKey);
    } else {
      next.set(storageKey, folders);
    }
    await this.#store.writeFolders(Object.fromEntries(next));
    this.#folders = next;
  }

  #statusNow(storageKey: string | null): HiddenLockStatus {
    const config = this.#currentConfig();
    const list = storageKey ? (this.#folders.get(storageKey) ?? []) : [];
    return {
      hasCode: Boolean(config.codeHash),
      hasHiddenFolders: list.length > 0,
      hiddenFolders: this.#unlocked ? [...list] : [],
      method: config.method,
      systemAuthAvailable: this.#auth.isAvailable(),
      systemAuthLabel: this.#auth.label(),
      unlocked: this.#unlocked,
    };
  }
}
