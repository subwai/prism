//! macOS implementations: non-replacing moves via `renamex_np(..., RENAME_EXCL)` with a safe
//! fallback for volumes such as SMB, directory listing via `opendir` + `fstatat`, and volume
//! identity via `getattrlist(ATTR_VOL_UUID)` (falling back to `statfs.f_fsid` / `st_dev`), and
//! copying a file's creation time and extended attributes via `copyfile(COPYFILE_XATTR)` and
//! `setattrlist(ATTR_CMN_CRTIME)`.

use crate::unix;
use crate::{DirectoryEntry, FsError, VolumeIdentity};
use std::ffi::c_char;
use std::fs;
use std::io;
use std::mem::{MaybeUninit, size_of};
use std::os::macos::fs::FileTimesExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

/// Moves `source` to `target` without replacing an existing entry.
pub fn move_without_replacing(source: &Path, target: &Path) -> Result<(), FsError> {
  if source == target {
    fs::symlink_metadata(source).map_err(unix::error_from_io)?;
    return Ok(());
  }
  let src = unix::path_to_cstring(source)?;
  let dst = unix::path_to_cstring(target)?;
  let rc = unsafe { libc::renamex_np(src.as_ptr(), dst.as_ptr(), libc::RENAME_EXCL) };
  if rc == 0 {
    return Ok(());
  }

  let err = io::Error::last_os_error();
  let errno = err.raw_os_error().unwrap_or(0);
  if errno == libc::EEXIST {
    if unix::is_same_directory_entry(source, target) {
      return unix::rename_raw(&src, &dst);
    }
    return Err(unix::error_from_errno(libc::EEXIST));
  }
  if errno == libc::ENOTSUP || errno == libc::EOPNOTSUPP || errno == libc::EINVAL {
    return unix::move_without_replacing_fallback(source, target, &src, &dst);
  }
  Err(unix::error_from_io(err))
}

/// Gives `target` the creation time and extended attributes of `source`. Extended attributes are
/// where macOS keeps Finder tags, comments and where a file was downloaded from; on an SMB share
/// they are the file's named streams.
pub fn copy_file_metadata(source: &Path, target: &Path) -> Result<(), FsError> {
  let src = unix::path_to_cstring(source)?;
  let dst = unix::path_to_cstring(target)?;
  // The system's own copy of every extended attribute, as Finder makes it, resource fork too.
  let rc = unsafe {
    libc::copyfile(
      src.as_ptr(),
      dst.as_ptr(),
      std::ptr::null_mut(),
      libc::COPYFILE_XATTR,
    )
  };
  if rc != 0 {
    return Err(unix::error_from_io(io::Error::last_os_error()));
  }
  let created = fs::metadata(source)
    .and_then(|meta| meta.created())
    .map_err(unix::error_from_io)?;
  // Rust's standard library sets it with `fsetattrlist` and `ATTR_CMN_CRTIME`, leaving the
  // other times as they are.
  fs::OpenOptions::new()
    .write(true)
    .open(target)
    .and_then(|file| file.set_times(fs::FileTimes::new().set_created(created)))
    .map_err(unix::error_from_io)
}

/// Lists direct children of `dir` with their kind, size, modified time, and inode.
pub fn list_directory(dir: &Path) -> Result<Vec<DirectoryEntry>, FsError> {
  unix::list_directory(dir)
}

pub use unix::{file_id, file_id_of_open_file, flush_folder, open_with_write_lock};

/// Output buffer layout returned by `getattrlist` when requesting `ATTR_CMN_RETURNED_ATTRS` and
/// `ATTR_VOL_INFO | ATTR_VOL_UUID`. Every field is 4-byte or 1-byte aligned, so `#[repr(C)]` has
/// no padding between fields.
#[repr(C)]
struct VolumeUuidBuffer {
  length: u32,
  returned: libc::attribute_set_t,
  uuid: [u8; 16],
}

fn format_uuid(bytes: [u8; 16]) -> String {
  format!(
    "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
    bytes[0],
    bytes[1],
    bytes[2],
    bytes[3],
    bytes[4],
    bytes[5],
    bytes[6],
    bytes[7],
    bytes[8],
    bytes[9],
    bytes[10],
    bytes[11],
    bytes[12],
    bytes[13],
    bytes[14],
    bytes[15],
  )
}

/// Asks macOS for the volume's persistent 128-bit UUID via `getattrlist(ATTR_VOL_UUID)`.
/// Unlike `st_dev` or `f_fsid`, this UUID stays the same across reboots and remounts.
fn read_volume_uuid(path_ptr: *const c_char) -> Option<String> {
  let mut attr_list: libc::attrlist = unsafe { std::mem::zeroed() };
  attr_list.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
  attr_list.commonattr = libc::ATTR_CMN_RETURNED_ATTRS;
  attr_list.volattr = libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID;

  let mut buf = MaybeUninit::<VolumeUuidBuffer>::zeroed();
  let rc = unsafe {
    libc::getattrlist(
      path_ptr,
      (&mut attr_list as *mut libc::attrlist).cast(),
      buf.as_mut_ptr().cast(),
      size_of::<VolumeUuidBuffer>(),
      libc::FSOPT_NOFOLLOW,
    )
  };
  if rc != 0 {
    return None;
  }
  let buf = unsafe { buf.assume_init() };
  if (buf.returned.volattr & libc::ATTR_VOL_UUID) == 0 || buf.uuid == [0u8; 16] {
    return None;
  }
  Some(format_uuid(buf.uuid))
}

/// Reads the volume's persistent UUID (falling back to `statfs.f_fsid`, then `st_dev`) paired
/// with `lstat`'s `st_ino` for `dir`.
pub fn volume_identity(dir: &Path) -> Result<VolumeIdentity, FsError> {
  let meta = fs::symlink_metadata(dir).map_err(unix::error_from_io)?;
  let root_file_id = meta.ino().to_string();
  let c_dir = unix::path_to_cstring(dir)?;

  if let Some(volume_id) = read_volume_uuid(c_dir.as_ptr()) {
    return Ok(VolumeIdentity {
      volume_id,
      root_file_id,
    });
  }

  let mut fs_info = MaybeUninit::<libc::statfs>::zeroed();
  let rc = unsafe { libc::statfs(c_dir.as_ptr(), fs_info.as_mut_ptr()) };
  if rc == 0 {
    let fs_info = unsafe { fs_info.assume_init() };
    // Some filesystems only report `ATTR_VOL_UUID` when asked at their mount point.
    if let Some(volume_id) = read_volume_uuid(fs_info.f_mntonname.as_ptr()) {
      return Ok(VolumeIdentity {
        volume_id,
        root_file_id,
      });
    }
    let [lo, hi]: [u32; 2] = unsafe { std::mem::transmute(fs_info.f_fsid) };
    if lo != 0 || hi != 0 {
      return Ok(VolumeIdentity {
        volume_id: format!("{lo:08x}-{hi:08x}"),
        root_file_id,
      });
    }
  }

  Ok(VolumeIdentity {
    volume_id: format!("dev:{:x}", meta.dev()),
    root_file_id,
  })
}
