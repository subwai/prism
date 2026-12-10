//! Windows implementation using `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`, which moves
//! both files and folders atomically and refuses to replace an existing target.

use crate::MoveError;
use std::fs;
use std::io;
use std::path::Path;
use windows::Win32::Foundation::{
  CloseHandle, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_BAD_NET_NAME, ERROR_BAD_NETPATH,
  ERROR_BUSY, ERROR_DIR_NOT_EMPTY, ERROR_DIRECTORY, ERROR_DISK_FULL, ERROR_FILE_EXISTS,
  ERROR_FILE_NOT_FOUND, ERROR_FILENAME_EXCED_RANGE, ERROR_HANDLE_DISK_FULL, ERROR_INVALID_DRIVE,
  ERROR_INVALID_NAME, ERROR_INVALID_PARAMETER, ERROR_LOCK_VIOLATION, ERROR_NETNAME_DELETED,
  ERROR_NOT_SAME_DEVICE, ERROR_OPERATION_ABORTED, ERROR_PATH_NOT_FOUND, ERROR_SEM_TIMEOUT,
  ERROR_SHARING_VIOLATION, ERROR_UNEXP_NET_ERR, ERROR_WRITE_PROTECT, HANDLE, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
  BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_ATTRIBUTE_DIRECTORY, FILE_FLAG_BACKUP_SEMANTICS,
  FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
  FILE_SHARE_WRITE, GetFileInformationByHandle, MOVE_FILE_FLAGS, MOVEFILE_REPLACE_EXISTING,
  MoveFileExW, OPEN_EXISTING,
};
use windows_core::HSTRING;

/// Closes a Win32 `HANDLE` when dropped.
struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
  fn drop(&mut self) {
    unsafe {
      let _ = CloseHandle(self.0);
    }
  }
}

/// Maps a Win32 error code to the standard POSIX/Node error code string.
fn win32_code(code: u32) -> &'static str {
  match WIN32_ERROR(code) {
    ERROR_ALREADY_EXISTS | ERROR_FILE_EXISTS => "EEXIST",
    ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_INVALID_DRIVE | ERROR_BAD_NETPATH
    | ERROR_BAD_NET_NAME => "ENOENT",
    ERROR_ACCESS_DENIED => "EACCES",
    ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION | ERROR_BUSY => "EBUSY",
    ERROR_FILENAME_EXCED_RANGE => "ENAMETOOLONG",
    ERROR_WRITE_PROTECT => "EROFS",
    ERROR_NOT_SAME_DEVICE => "EXDEV",
    ERROR_DIRECTORY => "ENOTDIR",
    ERROR_DIR_NOT_EMPTY => "ENOTEMPTY",
    ERROR_INVALID_PARAMETER | ERROR_INVALID_NAME => "EINVAL",
    ERROR_DISK_FULL | ERROR_HANDLE_DISK_FULL => "ENOSPC",
    ERROR_OPERATION_ABORTED | ERROR_NETNAME_DELETED | ERROR_UNEXP_NET_ERR => "EIO",
    ERROR_SEM_TIMEOUT => "ETIMEDOUT",
    _ => "UNKNOWN",
  }
}

fn error_from_win32(code: u32) -> MoveError {
  let name = win32_code(code);
  let io_error = io::Error::from_raw_os_error(code as i32);
  MoveError::new(name, format!("{name}: {io_error}"))
}

fn error_from_io(error: io::Error) -> MoveError {
  match error.raw_os_error() {
    Some(code) if code >= 0 => error_from_win32(code as u32),
    _ => MoveError::new("UNKNOWN", error.to_string()),
  }
}

fn parent_dir(path: &Path) -> &Path {
  match path.parent() {
    Some(parent) if !parent.as_os_str().is_empty() => parent,
    _ => Path::new("."),
  }
}

fn names_match_case_insensitively(source: &Path, target: &Path) -> bool {
  match (
    source.file_name().and_then(|name| name.to_str()),
    target.file_name().and_then(|name| name.to_str()),
  ) {
    (Some(left), Some(right)) => left.to_lowercase() == right.to_lowercase(),
    _ => false,
  }
}

/// Reads the volume serial number, file index, attributes, and link count for `path`.
fn file_info(path: &Path, follow_reparse: bool) -> Option<BY_HANDLE_FILE_INFORMATION> {
  let wide = HSTRING::from(path.as_os_str());
  let mut flags = FILE_FLAG_BACKUP_SEMANTICS;
  if !follow_reparse {
    flags |= FILE_FLAG_OPEN_REPARSE_POINT;
  }
  let handle = unsafe {
    CreateFileW(
      &wide,
      0,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      None,
      OPEN_EXISTING,
      FILE_FLAGS_AND_ATTRIBUTES(flags.0),
      None,
    )
  }
  .ok()?;
  let handle = OwnedHandle(handle);
  let mut info = BY_HANDLE_FILE_INFORMATION::default();
  unsafe { GetFileInformationByHandle(handle.0, &mut info) }.ok()?;
  Some(info)
}

fn same_file_id(a: &BY_HANDLE_FILE_INFORMATION, b: &BY_HANDLE_FILE_INFORMATION) -> bool {
  a.dwVolumeSerialNumber == b.dwVolumeSerialNumber
    && a.nFileIndexHigh == b.nFileIndexHigh
    && a.nFileIndexLow == b.nFileIndexLow
}

/// Whether `source` and `target` (already queried as `src_info` and `dst_info`) name the exact
/// same directory entry on a case-insensitive disk, while still distinguishing sibling hard links.
fn same_directory_entry(
  source: &Path,
  src_info: &BY_HANDLE_FILE_INFORMATION,
  target: &Path,
  dst_info: &BY_HANDLE_FILE_INFORMATION,
) -> bool {
  if !same_file_id(src_info, dst_info) {
    return false;
  }
  let (Some(src_parent), Some(dst_parent)) = (
    file_info(parent_dir(source), true),
    file_info(parent_dir(target), true),
  ) else {
    return false;
  };
  if !same_file_id(&src_parent, &dst_parent) {
    return false;
  }
  let is_dir = (src_info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
  if is_dir || src_info.nNumberOfLinks == 1 {
    return true;
  }
  names_match_case_insensitively(source, target)
}

fn is_same_directory_entry(source: &Path, target: &Path) -> bool {
  let (Some(src_info), Some(dst_info)) = (file_info(source, false), file_info(target, false))
  else {
    return false;
  };
  same_directory_entry(source, &src_info, target, &dst_info)
}

fn call_move(src: &HSTRING, dst: &HSTRING, flags: MOVE_FILE_FLAGS) -> Result<(), u32> {
  unsafe { MoveFileExW(src, dst, flags) }
    .map_err(|_| io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32)
}

/// Moves `source` to `target` without replacing an existing entry.
pub fn move_without_replacing(source: &Path, target: &Path) -> Result<(), MoveError> {
  if source == target {
    fs::symlink_metadata(source).map_err(error_from_io)?;
    return Ok(());
  }
  // On NTFS, `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` still succeeds when `source` and
  // `target` are two hard links to the same file record. Reject any existing target that is not
  // the exact same directory entry before calling `MoveFileExW`; concurrent creations of a new
  // file or folder at `target` are still rejected atomically by `MoveFileExW`.
  if let Some(dst_info) = file_info(target, false) {
    let Some(src_info) = file_info(source, false) else {
      fs::symlink_metadata(source).map_err(error_from_io)?;
      return Err(error_from_win32(ERROR_ALREADY_EXISTS.0));
    };
    if !same_directory_entry(source, &src_info, target, &dst_info) {
      return Err(error_from_win32(ERROR_ALREADY_EXISTS.0));
    }
  }
  let src = HSTRING::from(source.as_os_str());
  let dst = HSTRING::from(target.as_os_str());
  // Flags = 0 omits `MOVEFILE_REPLACE_EXISTING` and `MOVEFILE_COPY_ALLOWED`, so moves stay
  // atomic on the same volume and fail if `target` already exists. On NTFS, case-only renames
  // of both files and folders succeed directly here.
  match call_move(&src, &dst, MOVE_FILE_FLAGS(0)) {
    Ok(()) => Ok(()),
    Err(code) => {
      let win_err = WIN32_ERROR(code);
      if win_err == ERROR_ALREADY_EXISTS || win_err == ERROR_FILE_EXISTS {
        // Some volumes (such as FAT or certain SMB shares) refuse a case-only rename without
        // `MOVEFILE_REPLACE_EXISTING`. Allow it only when both paths name the exact same entry.
        if is_same_directory_entry(source, target) {
          return call_move(&src, &dst, MOVEFILE_REPLACE_EXISTING).map_err(error_from_win32);
        }
        return Err(error_from_win32(ERROR_ALREADY_EXISTS.0));
      }
      // Windows can report ERROR_ACCESS_DENIED when moving a file onto an existing directory.
      if win_err == ERROR_ACCESS_DENIED
        && fs::symlink_metadata(target).is_ok()
        && !is_same_directory_entry(source, target)
      {
        return Err(error_from_win32(ERROR_ALREADY_EXISTS.0));
      }
      Err(error_from_win32(code))
    }
  }
}
