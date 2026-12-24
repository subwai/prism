import { idsAbove, isInsideFolder, LIBRARY_FOLDER_ID, movedId } from '#entry-ids';

/**
 * The channels on which the window manages hidden folders and unlock state with the main process.
 * Hidden folder paths stay in the main process while locked and never cross to the window until
 * unlocked.
 */
export const HIDDEN_CHANNELS = {
  lock: 'hidden:lock',
  openSettings: 'hidden:open-settings',
  setFolderHidden: 'hidden:set-folder-hidden',
  status: 'hidden:status',
  statusChanged: 'hidden:status-changed',
  unlock: 'hidden:unlock',
  updateSettings: 'hidden:update-settings',
} as const;

/** How hidden folders are unlocked: the computer's own password/biometrics, or a preset code. */
export type HiddenUnlockMethod = 'code' | 'system';

/**
 * The current hidden-folders state for the open library, as the window sees it. While locked,
 * `hiddenFolders` is always empty so hidden folder names and paths never reach the window.
 */
export interface HiddenLockStatus {
  /** Active unlock method chosen in settings. */
  method: HiddenUnlockMethod;
  /** Whether the operating system supports verifying the signed-in user on this computer. */
  systemAuthAvailable: boolean;
  /** Platform wording for system auth (for example, "Touch ID or Mac Password"). */
  systemAuthLabel: string;
  /** Whether a preset code has been saved. */
  hasCode: boolean;
  /** Whether hidden folders are currently unlocked for this app session. */
  unlocked: boolean;
  /** Whether the open library has at least one folder marked hidden. */
  hasHiddenFolders: boolean;
  /** Explicitly hidden folder IDs of the open library while unlocked; empty while locked. */
  hiddenFolders: string[];
}

/** Result of attempting to unlock hidden folders. */
export type HiddenUnlockResult =
  | { kind: 'unlocked' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: string; retryAfterMs?: number };

/** Result of updating hidden-folder unlock settings. */
export type HiddenSettingsResult =
  | { kind: 'saved'; status: HiddenLockStatus }
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: string; retryAfterMs?: number };

/** Result of marking a folder hidden or unhiding it. */
export type SetFolderHiddenResult =
  | { kind: 'updated'; status: HiddenLockStatus }
  /** Preset code is the active unlock method, but no code has been set yet. */
  | { kind: 'needsCode' }
  | { kind: 'failed'; error: string };

/** Request to change the active unlock method or set/change the preset code. */
export interface UpdateHiddenSettingsInput {
  /** Desired active unlock method. */
  method: HiddenUnlockMethod;
  /** New preset code when setting or changing the code. */
  newCode?: string;
  /** Current preset code when verifying an existing code-based lock before changing settings. */
  currentCode?: string;
}

/** What the window can ask the main process about hidden folders and unlock settings. */
export interface HiddenFoldersAPI {
  /** Reads the current unlock status and (when unlocked) the open library's hidden folder IDs. */
  getStatus: () => Promise<HiddenLockStatus>;
  /** Subscribes to status changes from any window, menu, or sleep/screen-lock auto-lock. */
  onStatusChange: (listener: (status: HiddenLockStatus) => void) => () => void;
  /** Subscribes to requests from the app menu to open the Hidden Folders settings dialog. */
  onOpenSettings: (listener: () => void) => () => void;
  /** Unlocks hidden folders via system auth or by verifying `code`. */
  unlock: (code?: string) => Promise<HiddenUnlockResult>;
  /** Locks hidden folders immediately across every open window and library worker. */
  lock: () => Promise<void>;
  /** Marks `folderId` hidden or unhidden in the open library. */
  setFolderHidden: (folderId: string, hidden: boolean) => Promise<SetFolderHiddenResult>;
  /** Updates the active unlock method and/or preset code, verifying the current method first. */
  updateSettings: (input: UpdateHiddenSettingsInput) => Promise<HiddenSettingsResult>;
}

/** Minimum length for a preset unlock code. */
export const MIN_HIDDEN_CODE_LENGTH = 4;

/** Maximum length for a preset unlock code. */
export const MAX_HIDDEN_CODE_LENGTH = 128;

/**
 * Whether `entryId` is itself in `hiddenFolders` or inside any folder in `hiddenFolders`.
 * The library root `.` is never hidden.
 */
export function isPathHidden(hiddenFolders: ReadonlySet<string>, entryId: string): boolean {
  if (hiddenFolders.size === 0 || entryId === LIBRARY_FOLDER_ID) {
    return false;
  }
  if (hiddenFolders.has(entryId)) {
    return true;
  }
  for (const ancestor of idsAbove(entryId)) {
    if (ancestor !== LIBRARY_FOLDER_ID && hiddenFolders.has(ancestor)) {
      return true;
    }
  }
  return false;
}

/**
 * Keeps only the outermost hidden folders from `hiddenFolders`, dropping any folder already
 * inside another hidden folder. Sorted so results stay deterministic and subtraction never
 * double-counts nested folders.
 */
export function topLevelHiddenFolders(hiddenFolders: readonly string[]): string[] {
  const unique = [...new Set(hiddenFolders.filter((id) => id !== LIBRARY_FOLDER_ID))].toSorted();
  const kept: string[] = [];
  for (const id of unique) {
    if (!kept.some((outer) => isInsideFolder(id, outer))) {
      kept.push(id);
    }
  }
  return kept;
}

/**
 * Every visible ancestor of the hidden folders, including `.` when at least one folder is hidden.
 * Only these folders can have their tile covers or `hasEntries`/`hasSubfolders` flags affected by
 * hiding `hiddenFolders`.
 */
export function ancestorsOfHiddenFolders(hiddenFolders: readonly string[]): Set<string> {
  const top = topLevelHiddenFolders(hiddenFolders);
  const hiddenSet = new Set(top);
  const ancestors = new Set<string>();
  for (const id of top) {
    for (const ancestor of idsAbove(id)) {
      if (!isPathHidden(hiddenSet, ancestor)) {
        ancestors.add(ancestor);
      }
    }
  }
  return ancestors;
}

/**
 * The nearest folder at or above `folderId` that is not hidden, falling back to the library root
 * `.`. Used to navigate cleanly out of a folder when it is hidden or locked.
 */
export function nearestVisibleFolder(hiddenFolders: ReadonlySet<string>, folderId: string): string {
  if (!isPathHidden(hiddenFolders, folderId)) {
    return folderId;
  }
  for (const ancestor of idsAbove(folderId)) {
    if (!isPathHidden(hiddenFolders, ancestor)) {
      return ancestor;
    }
  }
  return LIBRARY_FOLDER_ID;
}

/**
 * Updates `hiddenFolders` after `from` was renamed to `to` inside Prism, keeping the folder and
 * any hidden descendants hidden under their new paths.
 */
export function renameHiddenFolders(
  hiddenFolders: readonly string[],
  from: string,
  to: string,
): string[] {
  return [...new Set(hiddenFolders.map((id) => movedId(id, from, to)))].toSorted();
}
