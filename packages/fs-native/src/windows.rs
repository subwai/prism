//! Windows implementations:
//! - Non-replacing moves via `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`.
//! - Fast single-call directory listings via `GetFileInformationByHandleEx` (Windows' public Win32
//!   front-end to `NtQueryDirectoryFile`), reading 64 KiB batches of names, types, sizes, modified
//!   times, and 128-bit/64-bit file IDs without opening individual child files. Volumes that do
//!   not support file-ID directory classes (such as FAT, exFAT, or some SMB servers) fall back to
//!   `FindFirstFileExW` with `FindExInfoBasic` and `FIND_FIRST_EX_LARGE_FETCH`.
//! - Copying a file's creation time via `SetFileTime` and its named streams, found with
//!   `FindFirstStreamW`, onto a new file that replaces it.
//! - Volume identity via `GetFileInformationByHandleEx(FileIdInfo)` (128-bit ReFS/NTFS file ID and
//!   64-bit volume serial), falling back to `GetFileInformationByHandle`.
//! - The narrow write lock: opening one file to write with `FILE_SHARE_READ` only.

use crate::{DirectoryEntry, EntryKind, FsError, VolumeIdentity};
use std::fs;
use std::io;
use std::mem::{offset_of, size_of};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{FileTimesExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use windows::Win32::Foundation::{
  CloseHandle, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_BAD_NET_NAME, ERROR_BAD_NET_RESP,
  ERROR_BAD_NETPATH, ERROR_BUSY, ERROR_CALL_NOT_IMPLEMENTED, ERROR_DIR_NOT_EMPTY, ERROR_DIRECTORY,
  ERROR_DISK_FULL, ERROR_FILE_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_FILENAME_EXCED_RANGE,
  ERROR_HANDLE_DISK_FULL, ERROR_HANDLE_EOF, ERROR_INVALID_DRIVE, ERROR_INVALID_FUNCTION,
  ERROR_INVALID_LEVEL, ERROR_INVALID_NAME, ERROR_INVALID_PARAMETER, ERROR_LOCK_VIOLATION,
  ERROR_NETNAME_DELETED, ERROR_NO_MORE_FILES, ERROR_NOT_SAME_DEVICE, ERROR_NOT_SUPPORTED,
  ERROR_OPERATION_ABORTED, ERROR_PATH_NOT_FOUND, ERROR_SEM_TIMEOUT, ERROR_SHARING_VIOLATION,
  ERROR_UNEXP_NET_ERR, ERROR_WRITE_PROTECT, FILETIME, HANDLE, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
  BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_ATTRIBUTE_DEVICE, FILE_ATTRIBUTE_DIRECTORY,
  FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
  FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAGS_AND_ATTRIBUTES, FILE_ID_BOTH_DIR_INFO,
  FILE_ID_EXTD_DIR_INFO, FILE_ID_INFO, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES,
  FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FIND_FIRST_EX_LARGE_FETCH, FileBasicInfo,
  FileIdBothDirectoryInfo, FileIdBothDirectoryRestartInfo, FileIdExtdDirectoryInfo,
  FileIdExtdDirectoryRestartInfo, FileIdInfo, FindClose, FindExInfoBasic, FindExSearchNameMatch,
  FindFirstFileExW, FindFirstStreamW, FindNextFileW, FindNextStreamW, FindStreamInfoStandard,
  GetFileInformationByHandle, GetFileInformationByHandleEx, MOVE_FILE_FLAGS,
  MOVEFILE_REPLACE_EXISTING, MoveFileExW, OPEN_EXISTING, WIN32_FIND_DATAW, WIN32_FIND_STREAM_DATA,
};
use windows_core::HSTRING;

/// Standard Windows reparse tags from `winnt.h` that represent links to another path. Other
/// reparse points (such as OneDrive cloud placeholders) are still regular files or folders.
const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;

/// 64 KiB scratch buffer (8-byte aligned) for batched directory reads: large enough to fetch
/// hundreds of entries per kernel call while staying within SMB2's default query limit.
const LIST_BUFFER_WORDS: usize = (64 * 1024) / size_of::<u64>();

/// 100-nanosecond ticks between the Windows FILETIME epoch (1601-01-01 UTC) and Unix epoch
/// (1970-01-01 UTC).
const WINDOWS_TO_UNIX_EPOCH_TICKS: i128 = 116_444_736_000_000_000;
const TICKS_PER_SECOND: i128 = 10_000_000;

/// Closes a Win32 `HANDLE` when dropped.
struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
  fn drop(&mut self) {
    unsafe {
      let _ = CloseHandle(self.0);
    }
  }
}

/// Closes a `FindFirstFileExW` or `FindFirstStreamW` search handle when dropped.
struct OwnedFindHandle(HANDLE);

impl Drop for OwnedFindHandle {
  fn drop(&mut self) {
    unsafe {
      let _ = FindClose(self.0);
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
    ERROR_NOT_SUPPORTED | ERROR_INVALID_FUNCTION | ERROR_CALL_NOT_IMPLEMENTED => "ENOTSUP",
    _ => "UNKNOWN",
  }
}

fn last_win32_error() -> u32 {
  io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32
}

pub(crate) fn error_from_win32(code: u32) -> FsError {
  let name = win32_code(code);
  let io_error = io::Error::from_raw_os_error(code as i32);
  FsError::new(name, format!("{name}: {io_error}"))
}

fn error_from_last_os_error() -> FsError {
  error_from_win32(last_win32_error())
}

pub(crate) fn error_from_io(error: io::Error) -> FsError {
  match error.raw_os_error() {
    Some(code) if code >= 0 => error_from_win32(code as u32),
    _ => FsError::new("UNKNOWN", error.to_string()),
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
  unsafe { MoveFileExW(src, dst, flags) }.map_err(|_| last_win32_error())
}

/// Moves `source` to `target` without replacing an existing entry.
pub fn move_without_replacing(source: &Path, target: &Path) -> Result<(), FsError> {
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

fn filetime_ticks_to_ms(ticks: i64) -> f64 {
  let delta = i128::from(ticks) - WINDOWS_TO_UNIX_EPOCH_TICKS;
  let secs = delta.div_euclid(TICKS_PER_SECOND);
  let rem_100ns = delta.rem_euclid(TICKS_PER_SECOND);
  (secs as f64) * 1000.0 + (rem_100ns as f64) / 10_000.0
}

fn filetime_to_ms(ft: FILETIME) -> f64 {
  let ticks = ((u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime)) as i64;
  filetime_ticks_to_ms(ticks)
}

fn classify_attributes(attributes: u32, reparse_tag: u32) -> EntryKind {
  if (attributes & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0
    && (reparse_tag == IO_REPARSE_TAG_SYMLINK || reparse_tag == IO_REPARSE_TAG_MOUNT_POINT)
  {
    return EntryKind::Symlink;
  }
  if (attributes & FILE_ATTRIBUTE_DIRECTORY.0) != 0 {
    return EntryKind::Directory;
  }
  if (attributes & FILE_ATTRIBUTE_DEVICE.0) != 0 {
    return EntryKind::Other;
  }
  EntryKind::File
}

/// Formats a 128-bit Windows `FILE_ID_128` as an exact unsigned decimal string.
///
/// On NTFS, the low 8 bytes hold the 64-bit file ID and the high 8 bytes are zero, so reading all
/// 16 bytes in little-endian produces the exact same decimal string as the 64-bit NTFS ID. On
/// ReFS, all 128 bits are preserved without float precision loss. Returns `None` for missing IDs
/// (`0` or `FILE_INVALID_FILE_ID`, all `0xFF` bytes).
fn format_file_id_128(bytes: [u8; 16]) -> Option<String> {
  let id = u128::from_le_bytes(bytes);
  if id == 0 || id == u128::MAX {
    None
  } else {
    Some(id.to_string())
  }
}

/// Formats a 64-bit Windows `FileId` as an exact unsigned decimal string, returning `None` for
/// missing IDs (`0` or `FILE_INVALID_FILE_ID`, `-1`).
fn format_file_id_64(id: u64) -> Option<String> {
  if id == 0 || id == u64::MAX {
    None
  } else {
    Some(id.to_string())
  }
}

fn decode_utf16_bytes(bytes: &[u8]) -> Option<String> {
  if bytes.len() % 2 != 0 {
    return None;
  }
  let units: Vec<u16> = bytes
    .chunks_exact(2)
    .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
    .collect();
  Some(String::from_utf16_lossy(&units))
}

fn is_unsupported_info_class(code: u32) -> bool {
  matches!(
    WIN32_ERROR(code),
    ERROR_NOT_SUPPORTED
      | ERROR_INVALID_FUNCTION
      | ERROR_INVALID_PARAMETER
      | ERROR_INVALID_LEVEL
      | ERROR_CALL_NOT_IMPLEMENTED
      | ERROR_BAD_NET_RESP
  )
}

fn handle_is_directory(handle: HANDLE) -> Result<bool, FsError> {
  let mut basic = FILE_BASIC_INFO::default();
  let ok = unsafe {
    GetFileInformationByHandleEx(
      handle,
      FileBasicInfo,
      (&mut basic as *mut FILE_BASIC_INFO).cast(),
      size_of::<FILE_BASIC_INFO>() as u32,
    )
  };
  if ok.is_ok() {
    return Ok((basic.FileAttributes & FILE_ATTRIBUTE_DIRECTORY.0) != 0);
  }
  let mut info = BY_HANDLE_FILE_INFORMATION::default();
  unsafe { GetFileInformationByHandle(handle, &mut info) }
    .map_err(|_| error_from_last_os_error())?;
  Ok((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0) != 0)
}

fn parse_extd_dir_buffer(buffer: &[u64], out: &mut Vec<DirectoryEntry>) -> usize {
  let bytes = unsafe {
    std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), std::mem::size_of_val(buffer))
  };
  let name_field_offset = offset_of!(FILE_ID_EXTD_DIR_INFO, FileName);
  let mut offset = 0usize;
  let mut raw_count = 0usize;

  loop {
    if offset + name_field_offset > bytes.len() {
      break;
    }
    let mut info = FILE_ID_EXTD_DIR_INFO::default();
    unsafe {
      // Copy only the fixed header before the variable-length `FileName` so a short entry at the
      // very end of the 64 KiB buffer never reads past the buffer into struct tail padding.
      std::ptr::copy_nonoverlapping(
        bytes.as_ptr().add(offset),
        (&mut info as *mut FILE_ID_EXTD_DIR_INFO).cast::<u8>(),
        name_field_offset,
      );
    }
    if info.FileNameLength == 0 && info.NextEntryOffset == 0 {
      break;
    }
    let name_start = offset + name_field_offset;
    let Some(name_end) = name_start.checked_add(info.FileNameLength as usize) else {
      break;
    };
    if name_end > bytes.len() {
      break;
    }
    raw_count += 1;
    if let Some(name) = decode_utf16_bytes(&bytes[name_start..name_end])
      && name != "."
      && name != ".."
    {
      let kind = classify_attributes(info.FileAttributes, info.ReparsePointTag);
      let size = if kind == EntryKind::File {
        info.EndOfFile.max(0) as f64
      } else {
        0.0
      };
      out.push(DirectoryEntry {
        name,
        kind,
        size,
        mtime_ms: filetime_ticks_to_ms(info.LastWriteTime),
        file_id: format_file_id_128(info.FileId.Identifier),
      });
    }
    if info.NextEntryOffset == 0 {
      break;
    }
    let Some(next) = offset.checked_add(info.NextEntryOffset as usize) else {
      break;
    };
    if next <= offset || next >= bytes.len() {
      break;
    }
    offset = next;
  }

  raw_count
}

fn parse_both_dir_buffer(buffer: &[u64], out: &mut Vec<DirectoryEntry>) -> usize {
  let bytes = unsafe {
    std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), std::mem::size_of_val(buffer))
  };
  let name_field_offset = offset_of!(FILE_ID_BOTH_DIR_INFO, FileName);
  let mut offset = 0usize;
  let mut raw_count = 0usize;

  loop {
    if offset + name_field_offset > bytes.len() {
      break;
    }
    let mut info = FILE_ID_BOTH_DIR_INFO::default();
    unsafe {
      // Copy only the fixed header before the variable-length `FileName` so a short entry at the
      // very end of the 64 KiB buffer never reads past the buffer into struct tail padding.
      std::ptr::copy_nonoverlapping(
        bytes.as_ptr().add(offset),
        (&mut info as *mut FILE_ID_BOTH_DIR_INFO).cast::<u8>(),
        name_field_offset,
      );
    }
    if info.FileNameLength == 0 && info.NextEntryOffset == 0 {
      break;
    }
    let name_start = offset + name_field_offset;
    let Some(name_end) = name_start.checked_add(info.FileNameLength as usize) else {
      break;
    };
    if name_end > bytes.len() {
      break;
    }
    raw_count += 1;
    if let Some(name) = decode_utf16_bytes(&bytes[name_start..name_end])
      && name != "."
      && name != ".."
    {
      // For `FILE_ID_BOTH_DIR_INFO`, Windows puts the reparse tag in `EaSize` whenever
      // `FILE_ATTRIBUTE_REPARSE_POINT` is set.
      let kind = classify_attributes(info.FileAttributes, info.EaSize);
      let size = if kind == EntryKind::File {
        info.EndOfFile.max(0) as f64
      } else {
        0.0
      };
      out.push(DirectoryEntry {
        name,
        kind,
        size,
        mtime_ms: filetime_ticks_to_ms(info.LastWriteTime),
        file_id: format_file_id_64(info.FileId as u64),
      });
    }
    if info.NextEntryOffset == 0 {
      break;
    }
    let Some(next) = offset.checked_add(info.NextEntryOffset as usize) else {
      break;
    };
    if next <= offset || next >= bytes.len() {
      break;
    }
    offset = next;
  }

  raw_count
}

/// The names of `path`'s named streams, such as `:Zone.Identifier:$DATA`, leaving out its main
/// contents, the unnamed `::$DATA`.
fn named_streams(path: &Path) -> Result<Vec<String>, FsError> {
  let mut data = WIN32_FIND_STREAM_DATA::default();
  let wide = HSTRING::from(path.as_os_str());
  let handle = match unsafe {
    FindFirstStreamW(
      &wide,
      FindStreamInfoStandard,
      (&mut data as *mut WIN32_FIND_STREAM_DATA).cast(),
      None,
    )
  } {
    Ok(handle) => handle,
    Err(_) if last_win32_error() == ERROR_HANDLE_EOF.0 => return Ok(Vec::new()),
    Err(_) => return Err(error_from_last_os_error()),
  };
  let handle = OwnedFindHandle(handle);
  let mut names = Vec::new();
  loop {
    let length = data
      .cStreamName
      .iter()
      .position(|&unit| unit == 0)
      .unwrap_or(data.cStreamName.len());
    let name = String::from_utf16_lossy(&data.cStreamName[..length]);
    if name != "::$DATA" {
      names.push(name);
    }
    let next =
      unsafe { FindNextStreamW(handle.0, (&mut data as *mut WIN32_FIND_STREAM_DATA).cast()) };
    if next.is_err() {
      let code = last_win32_error();
      return if code == ERROR_HANDLE_EOF.0 {
        Ok(names)
      } else {
        Err(error_from_win32(code))
      };
    }
  }
}

/// `path` with `stream` after it, such as `photo.jpg:Zone.Identifier:$DATA`.
fn stream_path(path: &Path, stream: &str) -> std::path::PathBuf {
  let mut joined = path.as_os_str().to_owned();
  joined.push(stream);
  joined.into()
}

/// Gives `target` the creation time and named streams of `source`. Named streams are where NTFS
/// and SMB keep a file's extra data, such as a Mac's Finder tags on a share and where a file was
/// downloaded from. NTFS's older extended attributes, which only some system tools use, are not
/// copied.
pub fn copy_file_metadata(source: &Path, target: &Path) -> Result<(), FsError> {
  for stream in named_streams(source)? {
    let mut from = fs::File::open(stream_path(source, &stream)).map_err(error_from_io)?;
    let mut to = fs::File::create(stream_path(target, &stream)).map_err(error_from_io)?;
    io::copy(&mut from, &mut to).map_err(error_from_io)?;
  }
  let created = fs::metadata(source)
    .and_then(|meta| meta.created())
    .map_err(error_from_io)?;
  // Rust's standard library sets it with `SetFileTime`, leaving the other times as they are.
  fs::OpenOptions::new()
    .write(true)
    .open(target)
    .and_then(|file| file.set_times(fs::FileTimes::new().set_created(created)))
    .map_err(error_from_io)
}

/// Lists `handle` with `FileIdExtdDirectoryInfo` (128-bit IDs on NTFS/ReFS). Returns `Ok(None)`
/// when the volume does not support this info class so the caller can fall back cleanly.
fn list_with_extd_ids(
  handle: HANDLE,
  buffer: &mut [u64],
) -> Result<Option<Vec<DirectoryEntry>>, FsError> {
  let mut entries = Vec::new();
  let mut is_first = true;
  let byte_len = std::mem::size_of_val(buffer) as u32;

  loop {
    let class = if is_first {
      FileIdExtdDirectoryRestartInfo
    } else {
      FileIdExtdDirectoryInfo
    };
    let ok =
      unsafe { GetFileInformationByHandleEx(handle, class, buffer.as_mut_ptr().cast(), byte_len) };
    if ok.is_err() {
      let code = last_win32_error();
      if WIN32_ERROR(code) == ERROR_NO_MORE_FILES {
        return Ok(Some(entries));
      }
      if is_first && is_unsupported_info_class(code) {
        return Ok(None);
      }
      return Err(error_from_win32(code));
    }
    is_first = false;
    if parse_extd_dir_buffer(buffer, &mut entries) == 0 {
      return Ok(Some(entries));
    }
  }
}

/// Lists `handle` with `FileIdBothDirectoryInfo` (64-bit IDs). Returns `Ok(None)` when the volume
/// does not support this info class either.
fn list_with_both_ids(
  handle: HANDLE,
  buffer: &mut [u64],
) -> Result<Option<Vec<DirectoryEntry>>, FsError> {
  let mut entries = Vec::new();
  let mut is_first = true;
  let byte_len = std::mem::size_of_val(buffer) as u32;

  loop {
    let class = if is_first {
      FileIdBothDirectoryRestartInfo
    } else {
      FileIdBothDirectoryInfo
    };
    let ok =
      unsafe { GetFileInformationByHandleEx(handle, class, buffer.as_mut_ptr().cast(), byte_len) };
    if ok.is_err() {
      let code = last_win32_error();
      if WIN32_ERROR(code) == ERROR_NO_MORE_FILES {
        return Ok(Some(entries));
      }
      if is_first && is_unsupported_info_class(code) {
        return Ok(None);
      }
      return Err(error_from_win32(code));
    }
    is_first = false;
    if parse_both_dir_buffer(buffer, &mut entries) == 0 {
      return Ok(Some(entries));
    }
  }
}

fn find_search_pattern(dir: &Path) -> HSTRING {
  let mut wide: Vec<u16> = dir.as_os_str().encode_wide().collect();
  if !wide.is_empty() {
    let last = *wide.last().unwrap();
    if last != u16::from(b'\\') && last != u16::from(b'/') {
      wide.push(u16::from(b'\\'));
    }
  }
  wide.push(u16::from(b'*'));
  HSTRING::from_wide(&wide)
}

/// Fallback listing for volumes (such as FAT, exFAT, or older SMB servers) that do not support
/// file-ID directory queries. Still reads sizes, times, and attributes in large batches without
/// opening individual child files; `file_id` is `None`.
fn list_with_find_first_ex(dir: &Path) -> Result<Vec<DirectoryEntry>, FsError> {
  let pattern = find_search_pattern(dir);
  let mut data = WIN32_FIND_DATAW::default();
  let raw_handle = unsafe {
    FindFirstFileExW(
      &pattern,
      FindExInfoBasic,
      (&mut data as *mut WIN32_FIND_DATAW).cast(),
      FindExSearchNameMatch,
      None,
      FIND_FIRST_EX_LARGE_FETCH,
    )
  };
  let find_handle = match raw_handle {
    Ok(handle) => OwnedFindHandle(handle),
    Err(_) => {
      let code = last_win32_error();
      // The caller already verified that `dir` exists and is a directory, so an empty drive root
      // without `.` and `..` reports `ERROR_FILE_NOT_FOUND` or `ERROR_NO_MORE_FILES`.
      if matches!(
        WIN32_ERROR(code),
        ERROR_FILE_NOT_FOUND | ERROR_NO_MORE_FILES
      ) {
        return Ok(Vec::new());
      }
      return Err(error_from_win32(code));
    }
  };

  let mut entries = Vec::new();
  loop {
    let name_len = data
      .cFileName
      .iter()
      .position(|&unit| unit == 0)
      .unwrap_or(data.cFileName.len());
    let name = String::from_utf16_lossy(&data.cFileName[..name_len]);
    if name != "." && name != ".." {
      let kind = classify_attributes(data.dwFileAttributes, data.dwReserved0);
      let size = if kind == EntryKind::File {
        ((u64::from(data.nFileSizeHigh) << 32) | u64::from(data.nFileSizeLow)) as f64
      } else {
        0.0
      };
      entries.push(DirectoryEntry {
        name,
        kind,
        size,
        mtime_ms: filetime_to_ms(data.ftLastWriteTime),
        file_id: None,
      });
    }

    if unsafe { FindNextFileW(find_handle.0, &mut data) }.is_err() {
      let code = last_win32_error();
      if WIN32_ERROR(code) == ERROR_NO_MORE_FILES {
        break;
      }
      return Err(error_from_win32(code));
    }
  }

  Ok(entries)
}

/// Lists direct children of `dir` without opening individual child files.
pub fn list_directory(dir: &Path) -> Result<Vec<DirectoryEntry>, FsError> {
  let wide = HSTRING::from(dir.as_os_str());
  let handle = unsafe {
    CreateFileW(
      &wide,
      FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      None,
      OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS,
      None,
    )
  }
  .map_err(|_| error_from_last_os_error())?;
  let handle = OwnedHandle(handle);

  if !handle_is_directory(handle.0)? {
    return Err(error_from_win32(ERROR_DIRECTORY.0));
  }

  let mut buffer = vec![0u64; LIST_BUFFER_WORDS];
  if let Some(entries) = list_with_extd_ids(handle.0, &mut buffer)? {
    return Ok(entries);
  }
  if let Some(entries) = list_with_both_ids(handle.0, &mut buffer)? {
    return Ok(entries);
  }
  list_with_find_first_ex(dir)
}

/// Opens `path` only to read its attributes, sharing it fully, so the open never collides with
/// anyone else's, including a write under `open_with_write_lock`.
fn open_for_attributes(path: &Path) -> Result<OwnedHandle, FsError> {
  let wide = HSTRING::from(path.as_os_str());
  let handle = unsafe {
    CreateFileW(
      &wide,
      FILE_READ_ATTRIBUTES.0,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      None,
      OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS,
      None,
    )
  }
  .map_err(|_| error_from_last_os_error())?;
  Ok(OwnedHandle(handle))
}

/// Reads the volume serial and file ID of the open `handle`, trying the 128-bit
/// `GetFileInformationByHandleEx(FileIdInfo)` that ReFS needs first, then the 64-bit
/// `GetFileInformationByHandle`.
fn identity_of_handle(handle: HANDLE) -> Result<VolumeIdentity, FsError> {
  let mut id_info = FILE_ID_INFO::default();
  let extd_ok = unsafe {
    GetFileInformationByHandleEx(
      handle,
      FileIdInfo,
      (&mut id_info as *mut FILE_ID_INFO).cast(),
      size_of::<FILE_ID_INFO>() as u32,
    )
  };
  if extd_ok.is_ok() {
    let raw_id = u128::from_le_bytes(id_info.FileId.Identifier);
    if raw_id != u128::MAX && (raw_id != 0 || id_info.VolumeSerialNumber != 0) {
      return Ok(VolumeIdentity {
        volume_id: format!("{:016x}", id_info.VolumeSerialNumber),
        root_file_id: raw_id.to_string(),
      });
    }
  }

  let mut basic_info = BY_HANDLE_FILE_INFORMATION::default();
  unsafe { GetFileInformationByHandle(handle, &mut basic_info) }
    .map_err(|_| error_from_last_os_error())?;
  let file_id = (u64::from(basic_info.nFileIndexHigh) << 32) | u64::from(basic_info.nFileIndexLow);
  Ok(VolumeIdentity {
    volume_id: format!("{:08x}", basic_info.dwVolumeSerialNumber),
    root_file_id: file_id.to_string(),
  })
}

/// Reads the volume serial number and folder file ID of `dir`.
pub fn volume_identity(dir: &Path) -> Result<VolumeIdentity, FsError> {
  let handle = open_for_attributes(dir)?;
  identity_of_handle(handle.0)
}

/// Opens `path` to read and write while others may only read it: the narrow write lock.
///
/// Sharing only `FILE_SHARE_READ` makes Windows refuse any other open that writes or deletes the
/// file while this one is open, with a sharing violation (`EBUSY`), and refuse this open if
/// someone already has the file open to write. Before it answers, Windows breaks the oplock or
/// lease an SMB client such as a Mac holds on the file, which makes that client send the writes
/// it still holds in its cache first. The lock lasts only as long as the handle is open, which is
/// one write of about 10 ms.
pub fn open_with_write_lock(path: &Path) -> Result<fs::File, FsError> {
  fs::OpenOptions::new()
    .read(true)
    .write(true)
    .share_mode(FILE_SHARE_READ.0)
    .open(path)
    .map_err(error_from_io)
}

/// Waits until the disk holds the names in `folder`, such as a file just moved into it.
///
/// A rename on NTFS is first recorded only in memory, in the volume's log, which Windows writes
/// out a few seconds later, so a power cut in between can undo it. `FlushFileBuffers` on the
/// folder writes that log out. Windows flushes only a handle opened to write, and opens a folder
/// at all only with `FILE_FLAG_BACKUP_SEMANTICS`; opening a folder to write needs the right to
/// add files to it, which a writer moving files into it has anyway. On a network share this
/// becomes an SMB2 FLUSH, which only the server can act on: a Samba server allows it on a folder
/// opened to add files, and what a Windows server answers is not verified. A refusal that says
/// the call isn't supported comes back as `ENOTSUP` or `EINVAL`.
pub fn flush_folder(folder: &Path) -> Result<(), FsError> {
  fs::OpenOptions::new()
    .write(true)
    .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0)
    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
    .open(folder)
    .and_then(|handle| handle.sync_all())
    .map_err(error_from_io)
}

/// The file ID of the open `file`, as an exact decimal string, read the same way as
/// `volume_identity`'s so the two always match.
pub fn file_id_of_open_file(file: &fs::File) -> Result<String, FsError> {
  Ok(identity_of_handle(HANDLE(file.as_raw_handle()))?.root_file_id)
}

/// The file ID of the file at `path`, as an exact decimal string.
pub fn file_id(path: &Path) -> Result<String, FsError> {
  let handle = open_for_attributes(path)?;
  Ok(identity_of_handle(handle.0)?.root_file_id)
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::ptr::copy_nonoverlapping;

  #[test]
  fn converts_windows_filetime_to_unix_milliseconds() {
    // 1970-01-01T00:00:00.000Z
    assert_eq!(
      filetime_ticks_to_ms(WINDOWS_TO_UNIX_EPOCH_TICKS as i64),
      0.0
    );
    // 2024-01-02T03:04:05.6789Z -> 1704164645678.9 ms
    let unix_secs: i128 = 1_704_164_645;
    let ticks = WINDOWS_TO_UNIX_EPOCH_TICKS + unix_secs * TICKS_PER_SECOND + 6_789_000;
    assert!((filetime_ticks_to_ms(ticks as i64) - 1_704_164_645_678.9).abs() < 1e-6);
  }

  #[test]
  fn formats_64_and_128_bit_file_ids_without_precision_loss() {
    // NTFS 64-bit file ID stored in the low 8 bytes of FILE_ID_128 (high 8 bytes zero).
    let ntfs_id: u64 = 0x0001_0000_0000_002a;
    let mut ntfs_128 = [0u8; 16];
    ntfs_128[..8].copy_from_slice(&ntfs_id.to_le_bytes());
    assert_eq!(
      format_file_id_128(ntfs_128),
      Some("281474976710698".to_string())
    );
    assert_eq!(
      format_file_id_64(ntfs_id),
      Some("281474976710698".to_string())
    );

    // ReFS 128-bit file ID exceeding u64::MAX and JS Number.MAX_SAFE_INTEGER.
    let refs_id: u128 = (u128::from(0x1234_5678_9abc_def0u64) << 64) | 0xfedc_ba98_7654_3210u128;
    assert_eq!(
      format_file_id_128(refs_id.to_le_bytes()),
      Some(refs_id.to_string())
    );

    // Missing / invalid IDs map to None.
    assert_eq!(format_file_id_128([0u8; 16]), None);
    assert_eq!(format_file_id_128([0xFFu8; 16]), None);
    assert_eq!(format_file_id_64(0), None);
    assert_eq!(format_file_id_64(u64::MAX), None);
  }

  #[test]
  fn classifies_windows_attributes_and_reparse_tags() {
    assert_eq!(classify_attributes(0, 0), EntryKind::File);
    assert_eq!(
      classify_attributes(FILE_ATTRIBUTE_DIRECTORY.0, 0),
      EntryKind::Directory
    );
    assert_eq!(
      classify_attributes(FILE_ATTRIBUTE_REPARSE_POINT.0, IO_REPARSE_TAG_SYMLINK),
      EntryKind::Symlink
    );
    assert_eq!(
      classify_attributes(
        FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0,
        IO_REPARSE_TAG_MOUNT_POINT
      ),
      EntryKind::Symlink
    );
    // Cloud placeholder reparse point is still a regular file, not a symlink.
    assert_eq!(
      classify_attributes(FILE_ATTRIBUTE_REPARSE_POINT.0, 0x9000_001A),
      EntryKind::File
    );
    assert_eq!(
      classify_attributes(FILE_ATTRIBUTE_DEVICE.0, 0),
      EntryKind::Other
    );
  }

  #[test]
  fn parses_extd_dir_buffer_skipping_dots() {
    let mut buffer = vec![0u64; 256];
    let bytes = unsafe {
      std::slice::from_raw_parts_mut(
        buffer.as_mut_ptr().cast::<u8>(),
        std::mem::size_of_val(&buffer[..]),
      )
    };
    let name_offset = offset_of!(FILE_ID_EXTD_DIR_INFO, FileName);

    let write_record =
      |buf: &mut [u8], offset: usize, next_offset: u32, info: FILE_ID_EXTD_DIR_INFO, name: &str| {
        let mut rec = info;
        let units: Vec<u16> = name.encode_utf16().collect();
        rec.NextEntryOffset = next_offset;
        rec.FileNameLength = (units.len() * 2) as u32;
        unsafe {
          copy_nonoverlapping(
            (&rec as *const FILE_ID_EXTD_DIR_INFO).cast::<u8>(),
            buf.as_mut_ptr().add(offset),
            name_offset,
          );
        }
        for (idx, unit) in units.iter().enumerate() {
          let pos = offset + name_offset + idx * 2;
          buf[pos..pos + 2].copy_from_slice(&unit.to_le_bytes());
        }
      };

    let mut dot = FILE_ID_EXTD_DIR_INFO::default();
    dot.FileAttributes = FILE_ATTRIBUTE_DIRECTORY.0;
    write_record(bytes, 0, 128, dot, ".");

    let mut photo = FILE_ID_EXTD_DIR_INFO::default();
    photo.EndOfFile = 4096;
    photo.LastWriteTime = (WINDOWS_TO_UNIX_EPOCH_TICKS + 1_700_000_000 * TICKS_PER_SECOND) as i64;
    photo.FileId.Identifier = 987_654_321_098_765_432_100u128.to_le_bytes();
    write_record(bytes, 128, 0, photo, "café.jpg");

    let mut entries = Vec::new();
    let raw = parse_extd_dir_buffer(&buffer, &mut entries);
    assert_eq!(raw, 2);
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].name, "café.jpg");
    assert_eq!(entries[0].kind, EntryKind::File);
    assert_eq!(entries[0].size, 4096.0);
    assert_eq!(entries[0].mtime_ms, 1_700_000_000_000.0);
    assert_eq!(entries[0].file_id.as_deref(), Some("987654321098765432100"));
  }
}
