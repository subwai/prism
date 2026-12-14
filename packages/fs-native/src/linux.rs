//! Linux implementations: non-replacing moves via `renameat2(..., RENAME_NOREPLACE)` with a safe
//! fallback on older kernels or filesystems, directory listing via `opendir` + `fstatat`, and
//! volume identity via `statfs.f_fsid` (falling back to `st_dev`), and copying a file's `user.`
//! extended attributes. Linux has no call that sets a file's creation (birth) time, so a new file
//! keeps its own.

use crate::unix;
use crate::{DirectoryEntry, FsError, VolumeIdentity};
use std::ffi::CString;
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

/// The names of `path`'s extended attributes, or none where its filesystem keeps none.
fn extended_attribute_names(path: &CString) -> Result<Vec<CString>, FsError> {
  let size = unsafe { libc::llistxattr(path.as_ptr(), std::ptr::null_mut(), 0) };
  if size < 0 {
    let err = io::Error::last_os_error();
    return match err.raw_os_error() {
      Some(libc::ENOTSUP) => Ok(Vec::new()),
      _ => Err(unix::error_from_io(err)),
    };
  }
  let mut names = vec![0u8; size as usize];
  let read = unsafe { libc::llistxattr(path.as_ptr(), names.as_mut_ptr().cast(), names.len()) };
  if read < 0 {
    return Err(unix::error_from_io(io::Error::last_os_error()));
  }
  names.truncate(read as usize);
  Ok(
    names
      .split(|&byte| byte == 0)
      .filter(|name| !name.is_empty())
      .filter_map(|name| CString::new(name).ok())
      .collect(),
  )
}

/// The value of `path`'s extended attribute `name`.
fn extended_attribute(path: &CString, name: &CString) -> Result<Vec<u8>, FsError> {
  let size = unsafe { libc::lgetxattr(path.as_ptr(), name.as_ptr(), std::ptr::null_mut(), 0) };
  if size < 0 {
    return Err(unix::error_from_io(io::Error::last_os_error()));
  }
  let mut value = vec![0u8; size as usize];
  let read = unsafe {
    libc::lgetxattr(
      path.as_ptr(),
      name.as_ptr(),
      value.as_mut_ptr().cast(),
      value.len(),
    )
  };
  if read < 0 {
    return Err(unix::error_from_io(io::Error::last_os_error()));
  }
  value.truncate(read as usize);
  Ok(value)
}

/// Gives `target` the `user.` extended attributes of `source`, the namespace apps keep their own
/// metadata in. The others belong to the system, such as security labels and access lists, and
/// a new file gets its own. The creation time can't be set on Linux, so it isn't.
pub fn copy_file_metadata(source: &Path, target: &Path) -> Result<(), FsError> {
  let src = unix::path_to_cstring(source)?;
  let dst = unix::path_to_cstring(target)?;
  for name in extended_attribute_names(&src)? {
    if !name.as_bytes().starts_with(b"user.") {
      continue;
    }
    let value = extended_attribute(&src, &name)?;
    let rc = unsafe {
      libc::lsetxattr(
        dst.as_ptr(),
        name.as_ptr(),
        value.as_ptr().cast(),
        value.len(),
        0,
      )
    };
    if rc != 0 {
      return Err(unix::error_from_io(io::Error::last_os_error()));
    }
  }
  Ok(())
}

/// Lists direct children of `dir` with their kind, size, modified time, and inode.
pub fn list_directory(dir: &Path) -> Result<Vec<DirectoryEntry>, FsError> {
  unix::list_directory(dir)
}

pub use unix::{file_id, file_id_of_open_file, flush_folder, open_with_write_lock};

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
