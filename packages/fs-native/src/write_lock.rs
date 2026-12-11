//! The narrow write lock: one file opened for one short write, which Node reads, writes and
//! closes through the handle this module hands back.
//!
//! Only the open differs between systems (see each system's `open_with_write_lock`); reading,
//! writing, the file's size and times, and closing work the same everywhere through Rust's
//! `std::fs::File`. Node can't use a handle opened outside its own `fs`, so every call on the file
//! goes through this module, on libuv's thread pool like the rest of the addon.

use crate::{FsError, FsFailure, system};
use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Result, Task};
use napi_derive::napi;
use std::fs::File;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;

/// The open file, shared with the calls running on the thread pool, or `None` once closed.
type SharedFile = Arc<Mutex<Option<File>>>;

/// A file opened under the narrow write lock. Closing it releases the lock.
#[napi]
pub struct LockedFile {
  file: SharedFile,
}

/// A file's size, modified time and ID, read through its open handle.
#[napi(object)]
pub struct LockedFileStats {
  /// Size in bytes.
  pub size: f64,
  /// Last modified time in milliseconds since the Unix epoch (UTC), worked out as Node's
  /// `Stats.mtimeMs` is, so the two compare equal.
  pub mtime_ms: f64,
  /// Exact unsigned decimal file ID, as `readFileId` gives it.
  pub file_id: String,
}

/// What one call on a locked file resolves with: what it read, or why it failed.
#[napi(object)]
pub struct LockedFileResult {
  /// The bytes `read` read.
  pub bytes: Option<Buffer>,
  /// The file's size, modified time and ID, from `stat`.
  pub stats: Option<LockedFileStats>,
  /// Why the call failed, with a standard Node error code.
  pub error: Option<FsFailure>,
}

/// What a call on the open file gives back, before it is turned into a `LockedFileResult`.
pub enum Done {
  Nothing,
  Bytes(Vec<u8>),
  Stats(LockedFileStats),
}

/// The work one call does with the open file. `Option<File>` lets `close` take the file out.
type FileWork = Box<dyn FnOnce(&mut Option<File>) -> std::result::Result<Done, FsError> + Send>;

pub struct OnLockedFile {
  file: SharedFile,
  work: Option<FileWork>,
}

impl Task for OnLockedFile {
  type Output = std::result::Result<Done, FsError>;
  type JsValue = LockedFileResult;

  fn compute(&mut self) -> Result<Self::Output> {
    let work = self.work.take().expect("each call runs once");
    let mut file = self
      .file
      .lock()
      .unwrap_or_else(|poisoned| poisoned.into_inner());
    Ok(work(&mut file))
  }

  fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<LockedFileResult> {
    let mut result = LockedFileResult {
      bytes: None,
      stats: None,
      error: None,
    };
    match output {
      Ok(Done::Nothing) => {}
      Ok(Done::Bytes(bytes)) => result.bytes = Some(bytes.into()),
      Ok(Done::Stats(stats)) => result.stats = Some(stats),
      Err(error) => result.error = Some(error.into()),
    }
    Ok(result)
  }
}

/// The error for a call on a file already closed.
fn closed() -> FsError {
  FsError::new("EBADF", "EBADF: the locked file is already closed".into())
}

/// Runs `work` on the open file, failing if it was closed.
fn with_open_file(
  file: &mut Option<File>,
  work: impl FnOnce(&File) -> std::result::Result<Done, FsError>,
) -> std::result::Result<Done, FsError> {
  match file {
    Some(open) => work(open),
    None => Err(closed()),
  }
}

#[cfg(unix)]
fn read_some_at(file: &File, buffer: &mut [u8], position: u64) -> io::Result<usize> {
  file.read_at(buffer, position)
}

#[cfg(windows)]
fn read_some_at(file: &File, buffer: &mut [u8], position: u64) -> io::Result<usize> {
  file.seek_read(buffer, position)
}

#[cfg(unix)]
fn write_some_at(file: &File, bytes: &[u8], position: u64) -> io::Result<usize> {
  file.write_at(bytes, position)
}

#[cfg(windows)]
fn write_some_at(file: &File, bytes: &[u8], position: u64) -> io::Result<usize> {
  file.seek_write(bytes, position)
}

/// Reads up to `length` bytes at `position`, fewer only where the file ends.
fn read_at(file: &File, position: u64, length: usize) -> io::Result<Vec<u8>> {
  let mut bytes = vec![0; length];
  let mut filled = 0;
  while filled < length {
    let read = read_some_at(file, &mut bytes[filled..], position + filled as u64)?;
    if read == 0 {
      break;
    }
    filled += read;
  }
  bytes.truncate(filled);
  Ok(bytes)
}

/// Writes all of `bytes` at `position`.
fn write_at(file: &File, position: u64, bytes: &[u8]) -> io::Result<()> {
  let mut written = 0;
  while written < bytes.len() {
    let count = write_some_at(file, &bytes[written..], position + written as u64)?;
    if count == 0 {
      return Err(io::ErrorKind::WriteZero.into());
    }
    written += count;
  }
  Ok(())
}

/// `time` in milliseconds since the Unix epoch, as Node's `Stats.mtimeMs` works it out: whole
/// seconds times 1,000 plus the nanoseconds divided by 1,000,000.
fn milliseconds_since_epoch(time: SystemTime) -> f64 {
  match time.duration_since(UNIX_EPOCH) {
    Ok(after) => after.as_secs() as f64 * 1000.0 + f64::from(after.subsec_nanos()) / 1_000_000.0,
    Err(before) => {
      let before = before.duration();
      -(before.as_secs() as f64 * 1000.0 + f64::from(before.subsec_nanos()) / 1_000_000.0)
    }
  }
}

/// The time `milliseconds` after the Unix epoch, to the nanosecond.
fn time_from_milliseconds(milliseconds: f64) -> SystemTime {
  let nanos = (milliseconds.abs() * 1_000_000.0).round() as u64;
  if milliseconds >= 0.0 {
    UNIX_EPOCH + Duration::from_nanos(nanos)
  } else {
    UNIX_EPOCH - Duration::from_nanos(nanos)
  }
}

fn stats_of(file: &File) -> std::result::Result<Done, FsError> {
  let metadata = file.metadata().map_err(system_error)?;
  let modified = metadata.modified().map_err(system_error)?;
  Ok(Done::Stats(LockedFileStats {
    size: metadata.len() as f64,
    mtime_ms: milliseconds_since_epoch(modified),
    file_id: system::file_id_of_open_file(file)?,
  }))
}

#[cfg(unix)]
fn system_error(error: io::Error) -> FsError {
  crate::unix::error_from_io(error)
}

#[cfg(windows)]
fn system_error(error: io::Error) -> FsError {
  system::error_from_io(error)
}

impl LockedFile {
  fn run(
    &self,
    work: impl FnOnce(&mut Option<File>) -> std::result::Result<Done, FsError> + Send + 'static,
  ) -> AsyncTask<OnLockedFile> {
    AsyncTask::new(OnLockedFile {
      file: Arc::clone(&self.file),
      work: Some(Box::new(work)),
    })
  }
}

#[napi]
impl LockedFile {
  /// Reads up to `length` bytes at `position`, fewer only where the file ends.
  #[napi]
  pub fn read(&self, position: f64, length: u32) -> AsyncTask<OnLockedFile> {
    self.run(move |file| {
      with_open_file(file, |open| {
        read_at(open, position as u64, length as usize)
          .map(Done::Bytes)
          .map_err(system_error)
      })
    })
  }

  /// Writes all of `bytes` at `position`.
  #[napi]
  pub fn write(&self, position: f64, bytes: Buffer) -> AsyncTask<OnLockedFile> {
    let bytes = bytes.to_vec();
    self.run(move |file| {
      with_open_file(file, |open| {
        write_at(open, position as u64, &bytes)
          .map(|()| Done::Nothing)
          .map_err(system_error)
      })
    })
  }

  /// Reads the file's size, modified time and ID through the open handle.
  #[napi]
  pub fn stat(&self) -> AsyncTask<OnLockedFile> {
    self.run(|file| with_open_file(file, stats_of))
  }

  /// Sets the file's modified time, leaving its access time as it is.
  #[napi]
  pub fn set_modified_time(&self, mtime_ms: f64) -> AsyncTask<OnLockedFile> {
    self.run(move |file| {
      with_open_file(file, |open| {
        open
          .set_modified(time_from_milliseconds(mtime_ms))
          .map(|()| Done::Nothing)
          .map_err(system_error)
      })
    })
  }

  /// Waits until the disk holds everything written to the file.
  #[napi]
  pub fn flush_to_disk(&self) -> AsyncTask<OnLockedFile> {
    self.run(|file| {
      with_open_file(file, |open| {
        open
          .sync_all()
          .map(|()| Done::Nothing)
          .map_err(system_error)
      })
    })
  }

  /// Closes the file, which releases the lock. Closing it again does nothing.
  #[napi]
  pub fn close(&self) -> AsyncTask<OnLockedFile> {
    self.run(|file| {
      drop(file.take());
      Ok(Done::Nothing)
    })
  }
}

/// What opening a file under the lock resolves with: the open file, or why it couldn't be opened.
/// It only goes to JavaScript, as a class instance can't be read back from a plain object.
#[napi(object, object_from_js = false)]
pub struct OpenWithWriteLockResult {
  pub file: Option<LockedFile>,
  pub error: Option<FsFailure>,
}

pub struct OpeningWithWriteLock {
  path: PathBuf,
}

impl Task for OpeningWithWriteLock {
  type Output = std::result::Result<File, FsError>;
  type JsValue = OpenWithWriteLockResult;

  fn compute(&mut self) -> Result<Self::Output> {
    Ok(system::open_with_write_lock(&self.path))
  }

  fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<OpenWithWriteLockResult> {
    Ok(match output {
      Ok(file) => OpenWithWriteLockResult {
        file: Some(LockedFile {
          file: Arc::new(Mutex::new(Some(file))),
        }),
        error: None,
      },
      Err(error) => OpenWithWriteLockResult {
        file: None,
        error: Some(error.into()),
      },
    })
  }
}

/// Opens the file at `path` under the narrow write lock.
#[napi]
pub fn open_with_write_lock(path: String) -> AsyncTask<OpeningWithWriteLock> {
  AsyncTask::new(OpeningWithWriteLock { path: path.into() })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn converts_modified_times_as_node_does() {
    let time = UNIX_EPOCH + Duration::new(1_704_164_645, 678_900_000);
    assert_eq!(milliseconds_since_epoch(time), 1_704_164_645_678.9);
    assert_eq!(
      milliseconds_since_epoch(time_from_milliseconds(1_704_164_645_678.9)),
      1_704_164_645_678.9
    );
    assert_eq!(
      milliseconds_since_epoch(time_from_milliseconds(-1500.0)),
      -1500.0
    );
  }
}
