//! Linux implementation using `renameat2(..., RENAME_NOREPLACE)` with a safe fallback on
//! kernels or filesystems that do not support it.

use crate::MoveError;
use crate::unix;
use std::fs;
use std::io;
use std::path::Path;

/// Moves `source` to `target` without replacing an existing entry.
pub fn move_without_replacing(source: &Path, target: &Path) -> Result<(), MoveError> {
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
