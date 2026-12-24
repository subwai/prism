/** What a listed directory entry is, without following symbolic links. */
export type DirectoryEntryKind = 'file' | 'directory' | 'symlink' | 'other';

/** One direct child returned by `listDirectory`. */
export interface DirectoryEntry {
  /** File, folder, or link name inside the listed directory (never `.` or `..`). */
  name: string;
  /** Entry kind, without following symbolic links. */
  kind: DirectoryEntryKind;
  /** Size in bytes for regular files, or `0` for directories, symlinks, and other entries. */
  size: number;
  /** Last modified time in milliseconds since the Unix epoch (UTC). */
  mtimeMs: number;
  /**
   * Exact unsigned decimal file identifier on its volume (64-bit POSIX inode, 64-bit NTFS file ID,
   * or 128-bit ReFS file ID). Kept as a string so JavaScript numbers never round away the low bits.
   * `null` when the volume's directory listing cannot supply file IDs (such as the Windows
   * `FindFirstFileExW` fallback on FAT, exFAT, or some SMB shares).
   */
  fileId: string | null;
}

/**
 * Stable volume identifier paired with the root folder's own file ID.
 *
 * A read-only Prism Host cannot write anything into the library folder, so it saves this
 * pair in its own data to tell a real empty library apart from an unmounted drive or replaced
 * mount point.
 */
export interface VolumeIdentity {
  /** Persistent volume UUID (macOS), filesystem ID (Linux/macOS fallback), or volume serial (Windows). */
  volumeId: string;
  /** Exact unsigned decimal file ID (inode or NTFS/ReFS ID) of the checked folder. */
  rootFileId: string;
}

/**
 * Moves the file, link, or folder at `source` to `target` on the same volume, failing with an
 * `EEXIST` error instead of replacing an entry that is already at `target`. A rename that only
 * changes the capitalization of the same entry on a case-insensitive disk stays allowed.
 */
export function moveWithoutReplacing(source: string, target: string): Promise<void>;

/**
 * Gives the file at `target` the creation time and extended attributes of the file at `source`,
 * so a new file written to replace `source` keeps what Finder or Explorer showed of it, such as
 * its creation date and Finder tags. Rejects with standard Node errno codes when either file
 * cannot be read or written.
 *
 * - macOS: every extended attribute (`copyfile` with `COPYFILE_XATTR`), which on an SMB share are
 *   the file's named streams, and the creation time (`setattrlist` with `ATTR_CMN_CRTIME`).
 * - Windows: every named stream, and the creation time (`SetFileTime`). NTFS's older extended
 *   attributes, used only by some system tools, are not copied.
 * - Linux: the `user.` extended attributes. The creation time can't be set on Linux.
 */
export function copyFileMetadata(source: string, target: string): Promise<void>;

/**
 * Waits until the disk holds the names in `folder`, such as a file just moved into it, so a power
 * cut can't undo the move. Rejects with standard Node errno codes (`ENOENT`, `EACCES`, and so on).
 *
 * - macOS: `fcntl` with `F_FULLFSYNC` on the open folder, falling back to a plain `fsync` where the
 *   filesystem refuses it, as Apple's SMB client does for a folder.
 * - Linux: `fsync` on the open folder.
 * - Windows: `FlushFileBuffers` on the folder opened to write with `FILE_FLAG_BACKUP_SEMANTICS`,
 *   which writes out NTFS's log of renames. It needs the right to add files to the folder.
 */
export function flushFolder(folder: string): Promise<void>;

/**
 * Lists the direct children of `dir` with each entry's kind, size, modified time, and file ID.
 *
 * On Windows, this reads the whole folder in 64 KiB batches from a single directory handle without
 * opening individual files, avoiding per-file `stat` opens and antivirus checks across large
 * libraries. Rejects with standard Node errno codes (`ENOENT`, `ENOTDIR`, `EACCES`, and so on).
 */
export function listDirectory(dir: string): Promise<DirectoryEntry[]>;

/**
 * Reads the volume identifier and folder file ID of `dir`. Rejects with standard Node errno codes
 * (`ENOENT`, `EACCES`, and so on) when `dir` cannot be inspected.
 */
export function volumeIdentity(dir: string): Promise<VolumeIdentity>;

/**
 * Reads the exact file ID of the file or folder at `path`, without following a symbolic link: an
 * inode on macOS and Linux, a 64-bit NTFS or 128-bit ReFS file ID on Windows. It matches the
 * `fileId` a `LockedFile`'s `stat` gives. Rejects with standard Node errno codes.
 */
export function readFileId(path: string): Promise<string>;

/**
 * Thrown by `openWithWriteLock` when someone else has the file open to write, so the caller can
 * try again shortly. Its `code` is `EBUSY`, as Node gives for a Windows sharing violation.
 */
export class FileInUseError extends Error {
  readonly code: 'EBUSY';
  constructor(message: string);
}

/** A file's size, modified time and ID, read through a `LockedFile`'s open handle. */
export interface LockedFileStats {
  /** Size in bytes. */
  size: number;
  /** Last modified time in milliseconds since the Unix epoch, as Node's `Stats.mtimeMs` gives it. */
  mtimeMs: number;
  /** Exact unsigned decimal file ID, as `readFileId` gives it. */
  fileId: string;
}

/**
 * A file opened by `openWithWriteLock`. Every read and write goes through its one handle, and
 * closing it releases the lock. It reads, writes and syncs as Node's `FileHandle` does, by
 * position, so code written for a `FileHandle` can take it. Calls after `close` reject with
 * `EBADF`.
 */
export interface LockedFile {
  /** Reads up to `length` bytes at `position` into `buffer` at `offset`, fewer where the file ends. */
  read: (
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ buffer: Buffer; bytesRead: number }>;
  /** Writes `length` bytes of `buffer`, from `offset`, at `position`. */
  write: (
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ buffer: Buffer; bytesWritten: number }>;
  /** The file's size, modified time and ID, through the open handle. */
  stat: () => Promise<LockedFileStats>;
  /** Sets the file's modified time, leaving its access time as it is. */
  setModifiedTime: (mtimeMs: number) => Promise<void>;
  /** Waits until the disk holds everything written to the file. */
  sync: () => Promise<void>;
  /** Closes the file, releasing the lock. Closing it again does nothing. */
  close: () => Promise<void>;
}

/**
 * Opens the existing file at `path` to read and write for one short write, the narrow write lock.
 *
 * - Windows: the file is opened sharing only reading (`FILE_SHARE_READ`), so while it is open
 *   others may read it but no one else may open it to write or delete it. Windows first makes an
 *   SMB client, such as a Mac, send the writes it still holds in its cache. If someone already has
 *   the file open to write, this rejects with a `FileInUseError`.
 * - macOS and Linux: a plain open to read and write. Their locks are only advisory, so other
 *   writers aren't stopped, and on an SMB mount a lock would stop the host's reads too.
 *
 * Hold it only for one write, about 10 ms, and close it straight after.
 */
export function openWithWriteLock(path: string): Promise<LockedFile>;

/**
 * An active operating-system request to keep the computer awake while still allowing the display
 * to turn off, returned by `preventSystemSleep`.
 *
 * Call `release()` when the computer may sleep again. If the guard is garbage-collected first, the
 * native handle releases the OS request automatically.
 */
export interface SystemSleepGuard {
  /**
   * `true` while this guard holds an active OS sleep-prevention request; `false` after `release()`
   * or on Linux, where no OS request is acquired.
   */
  readonly isActive: boolean;
  /** Releases the OS sleep-prevention request. Calling it again does nothing. */
  release: () => void;
}

/**
 * Asks the operating system not to put the computer to idle sleep while still allowing the display
 * to turn off.
 *
 * - Windows: creates a kernel power request (`PowerCreateRequest` +
 *   `PowerSetRequest(PowerRequestSystemRequired)`), which works both in interactive user sessions
 *   and inside a `LocalService` Windows Service with nobody signed in.
 * - macOS: creates an IOKit power assertion (`IOPMAssertionCreateWithName` with
 *   `PreventUserIdleSystemSleep`).
 * - Linux: returns an inactive no-op guard (`isActive === false`).
 *
 * An empty or blank `reason` falls back to a default label (`"Prism Host"`).
 */
export function preventSystemSleep(reason: string): SystemSleepGuard;

/** Outcome of prompting the user to authenticate through the operating system. */
export interface SystemAuthOutcome {
  /** `true` when the operating system verified the user. */
  authenticated: boolean;
  /** `true` when the user dismissed or cancelled the prompt. */
  cancelled: boolean;
  /** Human-readable reason when authentication failed or is unavailable. */
  error?: string;
}

/**
 * Whether this computer can verify the signed-in user through the operating system:
 * - macOS: Touch ID, Apple Watch, or the Mac's login password (`LocalAuthentication`).
 * - Windows: Windows Hello, PIN, or account password (`UserConsentVerifier`).
 * - Linux: `false`.
 */
export function canAuthenticateUser(): boolean;

/**
 * Prompts the signed-in user to authenticate through the operating system, displaying `reason`
 * in the native prompt. Runs on libuv's thread pool so it never blocks JavaScript.
 */
export function authenticateUser(reason: string): Promise<SystemAuthOutcome>;
