//! Native file-system and operating-system calls that Node's `node:fs` cannot perform safely or
//! quickly across platforms: non-replacing moves, fast single-call directory listings with exact
//! file IDs, volume-plus-root identity lookups, copying a file's creation time and extended
//! attributes onto a new file that replaces it, the narrow write lock (`write_lock.rs`), and
//! idle system sleep prevention (`sleep.rs`).
//!
//! File-system calls run on libuv's thread pool so slow disks or network shares never stall the
//! worker's JavaScript event loop.

use napi::bindgen_prelude::{AsyncTask, Either, Null};
use napi::{Env, Result, Task};
use napi_derive::napi;
use std::path::PathBuf;

mod auth;
mod sleep;
#[cfg(unix)]
mod unix;
mod write_lock;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as system;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as system;

/// A structured system error returned across the native boundary so `index.js` can throw a
/// standard `Error` carrying the POSIX/Node errno `code` (such as `EEXIST`, `ENOENT`, or
/// `ENOTDIR`).
#[derive(Debug)]
pub struct FsError {
  pub code: &'static str,
  pub message: String,
}

impl FsError {
  pub fn new(code: &'static str, message: String) -> Self {
    Self { code, message }
  }
}

/// What a directory entry is, without following symbolic links.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum EntryKind {
  File,
  Directory,
  Symlink,
  Other,
}

impl EntryKind {
  pub fn as_str(self) -> &'static str {
    match self {
      Self::File => "file",
      Self::Directory => "directory",
      Self::Symlink => "symlink",
      Self::Other => "other",
    }
  }
}

/// One file, folder, or link returned by a directory listing.
#[derive(Debug, PartialEq)]
pub(crate) struct DirectoryEntry {
  /// Entry name inside the listed folder (never `.` or `..`).
  pub name: String,
  /// Entry kind, without following symbolic links.
  pub kind: EntryKind,
  /// File size in bytes for regular files, or `0` for other entry kinds.
  pub size: f64,
  /// Last modified time in milliseconds since the Unix epoch (UTC).
  pub mtime_ms: f64,
  /// Exact unsigned decimal file ID string (64-bit inode/NTFS ID or 128-bit ReFS ID), or `None`
  /// when the listing call on this volume cannot supply file IDs.
  pub file_id: Option<String>,
}

/// Stable volume identifier paired with the folder's own file ID.
///
/// A read-only Prism Host cannot write a library ID file into the library folder, so it stores
/// this pair in its own data to tell whether the library is still mounted at the same place
/// rather than missing or replaced by an empty mount point.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct VolumeIdentity {
  /// Volume UUID (macOS), filesystem ID (Linux/macOS fallback), or volume serial number (Windows).
  pub volume_id: String,
  /// Exact unsigned decimal file ID (inode or NTFS/ReFS ID) of the checked folder.
  pub root_file_id: String,
}

/// The failure payload handed to `index.js` when a system call fails.
#[napi(object)]
pub struct FsFailure {
  /// Standard POSIX/Node error code, such as `EEXIST`, `ENOENT`, or `ENOTDIR`.
  pub code: String,
  /// System-supplied error message prefixed with the code.
  pub message: String,
}

impl From<FsError> for FsFailure {
  fn from(error: FsError) -> Self {
    Self {
      code: error.code.to_string(),
      message: error.message,
    }
  }
}

/// JavaScript representation of one listed directory entry.
#[napi(object)]
pub struct JsDirectoryEntry {
  /// Entry name inside the listed folder.
  pub name: String,
  /// One of `"file"`, `"directory"`, `"symlink"`, or `"other"`.
  pub kind: String,
  /// File size in bytes for regular files, or `0` for other entry kinds.
  pub size: f64,
  /// Last modified time in milliseconds since the Unix epoch (UTC).
  pub mtime_ms: f64,
  /// Exact unsigned decimal file ID string, or `null` when unavailable.
  pub file_id: Either<String, Null>,
}

impl From<DirectoryEntry> for JsDirectoryEntry {
  fn from(entry: DirectoryEntry) -> Self {
    Self {
      name: entry.name,
      kind: entry.kind.as_str().to_string(),
      size: entry.size,
      mtime_ms: entry.mtime_ms,
      file_id: match entry.file_id {
        Some(id) => Either::A(id),
        None => Either::B(Null),
      },
    }
  }
}

/// Result payload returned by `list_directory` across the native boundary.
#[napi(object)]
pub struct ListDirectoryResult {
  /// Listed entries on success.
  pub entries: Option<Vec<JsDirectoryEntry>>,
  /// Structured errno failure when the directory could not be read.
  pub error: Option<FsFailure>,
}

/// JavaScript representation of a folder's volume and root-file identity.
#[napi(object)]
pub struct JsVolumeIdentity {
  /// Stable identifier of the volume holding the folder.
  pub volume_id: String,
  /// Exact unsigned decimal file ID of the folder itself.
  pub root_file_id: String,
}

impl From<VolumeIdentity> for JsVolumeIdentity {
  fn from(identity: VolumeIdentity) -> Self {
    Self {
      volume_id: identity.volume_id,
      root_file_id: identity.root_file_id,
    }
  }
}

/// Result payload returned by `volume_identity` across the native boundary.
#[napi(object)]
pub struct VolumeIdentityResult {
  /// Volume and folder identity on success.
  pub identity: Option<JsVolumeIdentity>,
  /// Structured errno failure when the path could not be queried.
  pub error: Option<FsFailure>,
}

pub struct Moving {
  source: PathBuf,
  target: PathBuf,
}

impl Task for Moving {
  type Output = Option<FsFailure>;
  type JsValue = Option<FsFailure>;

  fn compute(&mut self) -> Result<Option<FsFailure>> {
    match system::move_without_replacing(&self.source, &self.target) {
      Ok(()) => Ok(None),
      Err(error) => Ok(Some(error.into())),
    }
  }

  fn resolve(&mut self, _env: Env, output: Option<FsFailure>) -> Result<Option<FsFailure>> {
    Ok(output)
  }
}

pub struct CopyingMetadata {
  source: PathBuf,
  target: PathBuf,
}

impl Task for CopyingMetadata {
  type Output = Option<FsFailure>;
  type JsValue = Option<FsFailure>;

  fn compute(&mut self) -> Result<Option<FsFailure>> {
    match system::copy_file_metadata(&self.source, &self.target) {
      Ok(()) => Ok(None),
      Err(error) => Ok(Some(error.into())),
    }
  }

  fn resolve(&mut self, _env: Env, output: Option<FsFailure>) -> Result<Option<FsFailure>> {
    Ok(output)
  }
}

pub struct FlushingFolder {
  folder: PathBuf,
}

impl Task for FlushingFolder {
  type Output = Option<FsFailure>;
  type JsValue = Option<FsFailure>;

  fn compute(&mut self) -> Result<Option<FsFailure>> {
    match system::flush_folder(&self.folder) {
      Ok(()) => Ok(None),
      Err(error) => Ok(Some(error.into())),
    }
  }

  fn resolve(&mut self, _env: Env, output: Option<FsFailure>) -> Result<Option<FsFailure>> {
    Ok(output)
  }
}

pub struct ListingDirectory {
  dir: PathBuf,
}

impl Task for ListingDirectory {
  type Output = ListDirectoryResult;
  type JsValue = ListDirectoryResult;

  fn compute(&mut self) -> Result<ListDirectoryResult> {
    match system::list_directory(&self.dir) {
      Ok(entries) => Ok(ListDirectoryResult {
        entries: Some(entries.into_iter().map(Into::into).collect()),
        error: None,
      }),
      Err(error) => Ok(ListDirectoryResult {
        entries: None,
        error: Some(error.into()),
      }),
    }
  }

  fn resolve(&mut self, _env: Env, output: ListDirectoryResult) -> Result<ListDirectoryResult> {
    Ok(output)
  }
}

/// Result payload returned by `read_file_id` across the native boundary.
#[napi(object)]
pub struct FileIdResult {
  /// Exact unsigned decimal file ID on success.
  pub file_id: Option<String>,
  /// Structured errno failure when the path could not be queried.
  pub error: Option<FsFailure>,
}

pub struct ReadingFileId {
  path: PathBuf,
}

impl Task for ReadingFileId {
  type Output = FileIdResult;
  type JsValue = FileIdResult;

  fn compute(&mut self) -> Result<FileIdResult> {
    Ok(match system::file_id(&self.path) {
      Ok(file_id) => FileIdResult {
        file_id: Some(file_id),
        error: None,
      },
      Err(error) => FileIdResult {
        file_id: None,
        error: Some(error.into()),
      },
    })
  }

  fn resolve(&mut self, _env: Env, output: FileIdResult) -> Result<FileIdResult> {
    Ok(output)
  }
}

pub struct ReadingVolumeIdentity {
  dir: PathBuf,
}

impl Task for ReadingVolumeIdentity {
  type Output = VolumeIdentityResult;
  type JsValue = VolumeIdentityResult;

  fn compute(&mut self) -> Result<VolumeIdentityResult> {
    match system::volume_identity(&self.dir) {
      Ok(identity) => Ok(VolumeIdentityResult {
        identity: Some(identity.into()),
        error: None,
      }),
      Err(error) => Ok(VolumeIdentityResult {
        identity: None,
        error: Some(error.into()),
      }),
    }
  }

  fn resolve(&mut self, _env: Env, output: VolumeIdentityResult) -> Result<VolumeIdentityResult> {
    Ok(output)
  }
}

/// Moves `source` to `target` without replacing an existing entry. Resolves with `null` on
/// success, or with an `FsFailure` describing the system error code and message.
#[napi]
pub fn move_without_replacing(source: String, target: String) -> AsyncTask<Moving> {
  AsyncTask::new(Moving {
    source: source.into(),
    target: target.into(),
  })
}

/// Gives the file `target` the creation time and extended attributes of the file `source`, so a
/// new file written to replace `source` keeps them. Resolves with `null` on success, or with an
/// `FsFailure` describing the system error code and message.
#[napi]
pub fn copy_file_metadata(source: String, target: String) -> AsyncTask<CopyingMetadata> {
  AsyncTask::new(CopyingMetadata {
    source: source.into(),
    target: target.into(),
  })
}

/// Waits until the disk holds the names in `folder`, such as a file just moved into it. Resolves
/// with `null` on success, or with an `FsFailure` describing the system error code and message.
#[napi]
pub fn flush_folder(folder: String) -> AsyncTask<FlushingFolder> {
  AsyncTask::new(FlushingFolder {
    folder: folder.into(),
  })
}

/// Lists direct children of `dir` with their kind, byte size, modified time, and file ID.
#[napi]
pub fn list_directory(dir: String) -> AsyncTask<ListingDirectory> {
  AsyncTask::new(ListingDirectory { dir: dir.into() })
}

/// Reads the volume identifier and folder file ID of `dir`.
#[napi]
pub fn volume_identity(dir: String) -> AsyncTask<ReadingVolumeIdentity> {
  AsyncTask::new(ReadingVolumeIdentity { dir: dir.into() })
}

/// Reads the exact file ID of the file or folder at `path`, without following a symbolic link.
#[napi]
pub fn read_file_id(path: String) -> AsyncTask<ReadingFileId> {
  AsyncTask::new(ReadingFileId { path: path.into() })
}
