//! Linux implementations: non-replacing moves via `renameat2(..., RENAME_NOREPLACE)` with a safe
//! fallback on older kernels or filesystems, directory listing via `opendir` + `fstatat`, and
//! volume identity via `statfs.f_fsid` (falling back to `st_dev`).

use crate::unix;
use crate::{DirectoryEntry, FsError, VolumeIdentity};
use std::fs;
use std::io;
use std::mem::MaybeUninit;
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
  // Invoke the raw syscall so the binary stays independent of glibc's `renameat2` wrapper.
  let rc = unsafe {
    libc::syscall(
      libc::SYS_renameat2,
      libc::AT_FDCWD,
      src.as_ptr(),
      libc::AT_FDCWD,
      dst.as_ptr(),
      libc::RENAME_NOREPLACE,
    )
  };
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
  if errno == libc::ENOSYS || errno == libc::EINVAL || errno == libc::EOPNOTSUPP {
    return unix::move_without_replacing_fallback(source, target, &src, &dst);
  }
  Err(unix::error_from_io(err))
}

/// Lists direct children of `dir` with their kind, size, modified time, and inode.
pub fn list_directory(dir: &Path) -> Result<Vec<DirectoryEntry>, FsError> {
  unix::list_directory(dir)
}

/// Reads the filesystem's `statfs.f_fsid` (falling back to `st_dev` when a filesystem reports an
/// all-zero `f_fsid`) paired with `lstat`'s `st_ino` for `dir`.
pub fn volume_identity(dir: &Path) -> Result<VolumeIdentity, FsError> {
  let meta = fs::symlink_metadata(dir).map_err(unix::error_from_io)?;
  let root_file_id = meta.ino().to_string();
  let c_dir = unix::path_to_cstring(dir)?;

  let mut fs_info = MaybeUninit::<libc::statfs>::zeroed();
  let rc = unsafe { libc::statfs(c_dir.as_ptr(), fs_info.as_mut_ptr()) };
  if rc == 0 {
    let fs_info = unsafe { fs_info.assume_init() };
    // `libc::fsid_t` wraps `[c_int; 2]` in a private field on Linux, so read its two 32-bit
    // words directly (compile-time checked to match `fsid_t`'s exact size).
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
