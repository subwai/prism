# @prism/fs-native

A cross-platform Node addon, written in Rust, for file-system operations Node's own `node:fs`
does not expose safely or quickly across macOS, Windows, and Linux. Every call runs on libuv's
thread pool so slow disks or network shares never stall JavaScript, and every failure carries a
standard POSIX/Node error code (`EEXIST`, `ENOENT`, `ENOTDIR`, `EACCES`, and so on).

## What it covers

### Moving without replacing

Each platform uses the system's own non-replacing move, failing with `EEXIST` when the target is
taken instead of silently overwriting another file or folder, while keeping case-only renames of
the same entry allowed on case-insensitive disks.

| Platform | Mechanism                                                                           |
| -------- | ----------------------------------------------------------------------------------- |
| macOS    | `renamex_np` with `RENAME_EXCL`, with a safe fallback for volumes such as SMB       |
| Windows  | `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`                                   |
| Linux    | `renameat2` with `RENAME_NOREPLACE`, with a safe fallback where it is not supported |

### Keeping a file's metadata when it is replaced

A file written anew to replace another, such as a photo rated through a new copy, would otherwise
get a new creation date and lose its extended attributes, which is where Finder keeps its tags and
where a file was downloaded from. Copying them onto the new file before it takes the old one's
name keeps what the user sees of the file.

| Platform | Mechanism                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS    | `copyfile` with `COPYFILE_XATTR` for every extended attribute (named streams on an SMB share), and `setattrlist(ATTR_CMN_CRTIME)` for the creation time |
| Windows  | `FindFirstStreamW` to copy every named stream, and `SetFileTime` for the creation time; NTFS's older extended attributes are not copied                 |
| Linux    | `llistxattr` / `lgetxattr` / `lsetxattr` for the `user.` attributes only; Linux has no call that sets a file's creation time, so it isn't kept          |

Node's own `copyFile` keeps neither once the copy is rewritten by another tool, and doesn't copy
Finder's tags on macOS in the first place.

### Flushing a folder

Moving a file into a folder changes the folder's list of names, which the system first keeps
only in memory and writes out a few seconds later. A power cut in between can undo the move, as
if it never happened. Flushing the folder waits until the disk holds it, so a writer can say a
file is in place, and the device that sent it can let go of its copy, only once a power cut can't
take it back.

| Platform | Mechanism                                                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS    | `fcntl` with `F_FULLFSYNC` on the open folder, so the drive's own cache is written out too, falling back to a plain `fsync` where the filesystem refuses it, as Apple's SMB client does for a folder       |
| Linux    | `fsync` on the open folder                                                                                                                                                                                 |
| Windows  | `FlushFileBuffers` on the folder, opened to write with `FILE_FLAG_BACKUP_SEMANTICS`, which writes out the NTFS log that records renames. Node can't open a folder to write, so it can't do this on its own |

### Fast directory listing

Reading a folder with Node's `readdir` and `stat` opens every file one by one. On Windows,
walking a 2-million-photo library that way means millions of individual file opens, each one
inspected by Windows Defender, turning a scan of local disks into tens of minutes.

Windows already keeps every child's size, modified time, attributes, and file number inside the
folder itself. Opening the folder once and asking Windows for 64 KiB batches of entries reads
hundreds of files per call without opening any child file:

| Platform | Mechanism                                                                                                                                                                                                                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows  | `GetFileInformationByHandleEx` (Windows' public front-end to `NtQueryDirectoryFile`), trying 128-bit `FileIdExtdDirectoryInfo` (NTFS/ReFS), then 64-bit `FileIdBothDirectoryInfo`, and falling back to `FindFirstFileExW` (`FindExInfoBasic` + `FIND_FIRST_EX_LARGE_FETCH`, with `fileId: null`) on volumes such as FAT, exFAT, or older SMB shares |
| macOS    | `opendir` + `fstatat` (`AT_SYMLINK_NOFOLLOW`) relative to the open directory handle                                                                                                                                                                                                                                                                 |
| Linux    | `opendir` + `fstatat` (`AT_SYMLINK_NOFOLLOW`) relative to the open directory handle                                                                                                                                                                                                                                                                 |

A file ID (an inode on macOS and Linux, a 64-bit number on NTFS, or a 128-bit number on ReFS) is
the disk's own identifier for a file or folder. JavaScript numbers only hold 53 bits exactly, so
every file ID is returned as an exact unsigned decimal string instead of a number.

### Volume and root-folder identity

A read-only Prism Host may not write anything into the photo library. To tell a real
library apart from an unmounted drive or a new empty folder at the same path, it records two
identifiers from the disk itself: the volume's identifier (which disk partition it sits on) and
the root folder's own file ID (which folder on that disk it is).

| Platform | Mechanism                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows  | `GetFileInformationByHandleEx(FileIdInfo)` for the 64-bit volume serial and 128-bit file ID, falling back to `GetFileInformationByHandle`   |
| macOS    | `getattrlist(ATTR_VOL_UUID)` for the persistent volume UUID (falling back to `statfs.f_fsid`, then `st_dev`) paired with `lstat`'s `st_ino` |
| Linux    | `statfs.f_fsid` (falling back to `st_dev`) paired with `lstat`'s `st_ino`                                                                   |

### The narrow write lock

A writer that changes a few bytes of a photo or video opens it once and reads, checks and writes
through that one handle. `openWithWriteLock` hands back such a handle, `LockedFile`, which reads,
writes and syncs by position as Node's `FileHandle` does, so code written for one takes the other,
and also gives the file's size, modified time and exact file ID through the handle. Node can't use
a handle opened outside its own `fs`, so every call on it goes through the addon.

| Platform     | Mechanism                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows      | `CreateFileW` sharing only `FILE_SHARE_READ`: while the handle is open, others may read the file but not open it to write or delete it, and the open fails with a sharing violation if someone already has it open to write. Windows breaks an SMB client's oplock or lease first, so a Mac sends the writes it holds in its cache before the lock is granted. |
| macOS, Linux | A plain open to read and write. Their `flock` and `fcntl` locks are only advisory, so other writers ignore them, and on an SMB mount macOS would turn one into a lock on the server that stops the host's own reads.                                                                                                                                           |

A refused open rejects with a `FileInUseError`, whose `code` is `EBUSY`, so the caller can try
again a moment later. Hold the lock for one write, about 10 ms, and close it straight after.
`readFileId` reads a file's ID by its path the same way the handle does, so the two compare equal,
including ReFS's 128-bit IDs, which Node's own `stat` cuts short.

### Preventing idle system sleep

Prism Host runs as a background service and needs to keep the computer awake while indexing or
serving clients, without keeping the screen on. `preventSystemSleep` returns a `SystemSleepGuard`
whose `isActive` getter reflects whether an OS request is currently held; calling `release()` drops
it immediately (and is safe to call more than once), and Rust's `Drop` releases the OS handle if the
guard is garbage-collected first.

| Platform | Mechanism                                                                                                                                                                                                                                                             |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows  | `PowerCreateRequest` + `PowerSetRequest(PowerRequestSystemRequired)`, cleared with `PowerClearRequest` and `CloseHandle`. Works in both interactive sessions and a `LocalService` Windows Service with nobody signed in, while still allowing the display to turn off |
| macOS    | `IOPMAssertionCreateWithName` with `PreventUserIdleSystemSleep` (and `IOPMAssertionRelease`), which prevents idle system sleep while still allowing the display to sleep                                                                                              |
| Linux    | Safe no-op guard (`isActive` is `false` and `release()` does nothing)                                                                                                                                                                                                 |

### Verifying the signed-in user

Unlocking hidden folders with the computer's password or biometrics needs the system's own
authentication prompt, which Electron's `promptTouchID` only covers for Touch ID without a
password fallback. `canAuthenticateUser` reports whether the system supports it, and
`authenticateUser` prompts on libuv's thread pool so JavaScript never blocks.

| Platform | Mechanism                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS    | `LocalAuthentication` (`LAContext` with `LAPolicyDeviceOwnerAuthentication`), covering Touch ID, Apple Watch, and the Mac's login password                               |
| Windows  | WinRT `Windows.Security.Credentials.UI.UserConsentVerifier` (`CheckAvailabilityAsync` and `RequestVerificationAsync`), covering Windows Hello, PIN, and account password |
| Linux    | Reports unavailable (`canAuthenticateUser()` returns `false`), so Prism uses a preset code instead                                                                       |

## Layout

`src/` holds the Rust: one entry module with the calls Node sees, one shared module for common
Unix helpers, one module per platform, of which only the system's own is compiled, one module for
the write lock's handle, which works the same on every platform once the file is open, and one
module for idle system sleep prevention. Node loads the addon through the hand-written `index.js`
and `index.d.ts` at the package's root, so update `index.d.ts` when a call changes.

## Building

`pnpm turbo build -F @prism/fs-native` runs Cargo through [napi-rs](https://napi.rs) and writes a
`.node` file beside `index.js`; the tests build it first. On macOS it builds for Apple silicon
and Intel and joins the two into one addon with `lipo`. You need Rust;
[docs/development.md](../../docs/development.md#native-addons) says how to install it and how to
type-check the other platforms' code. CI builds and tests it on Windows and Linux, not on macOS,
so run its tests on a Mac after changing the macOS code.
