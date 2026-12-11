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
 * A read-only Prism Host cannot write a library ID file into the library folder, so it saves this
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
