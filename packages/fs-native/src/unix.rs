//! Shared POSIX helpers for macOS and Linux: errno mapping, same-entry detection for case-only
//! renames, and the fallback path used on filesystems that lack an atomic no-replace rename.

use crate::MoveError;
use std::ffi::CString;
use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

/// Maps a POSIX errno number to the standard Node error code string.
pub fn errno_code(errno: i32) -> &'static str {
  match errno {
    libc::EEXIST => "EEXIST",
    libc::ENOENT => "ENOENT",
    libc::EACCES => "EACCES",
    libc::EPERM => "EPERM",
    libc::EBUSY => "EBUSY",
    libc::ENAMETOOLONG => "ENAMETOOLONG",
    libc::EROFS => "EROFS",
    libc::EXDEV => "EXDEV",
    libc::ENOTDIR => "ENOTDIR",
    libc::EISDIR => "EISDIR",
    libc::ENOTEMPTY => "ENOTEMPTY",
    libc::EINVAL => "EINVAL",
    libc::EIO => "EIO",
    libc::ENOSPC => "ENOSPC",
    libc::ESTALE => "ESTALE",
    libc::ETIMEDOUT => "ETIMEDOUT",
    libc::ENXIO => "ENXIO",
    libc::EHOSTDOWN => "EHOSTDOWN",
    libc::EHOSTUNREACH => "EHOSTUNREACH",
    libc::ENETDOWN => "ENETDOWN",
    libc::ENETUNREACH => "ENETUNREACH",
    libc::ENOTCONN => "ENOTCONN",
    libc::ECONNRESET => "ECONNRESET",
    libc::ECONNABORTED => "ECONNABORTED",
    libc::ELOOP => "ELOOP",
    libc::EMLINK => "EMLINK",
    libc::ENOSYS => "ENOSYS",
    libc::ENOTSUP => "ENOTSUP",
    // On macOS, EOPNOTSUPP (102) is distinct from ENOTSUP (45); on Linux they share one value.
    #[cfg(target_os = "macos")]
    libc::EOPNOTSUPP => "ENOTSUP",
    _ => "UNKNOWN",
  }
}

pub fn error_from_errno(errno: i32) -> MoveError {
  let code = errno_code(errno);
  let io_error = io::Error::from_raw_os_error(errno);
  MoveError::new(code, format!("{code}: {io_error}"))
}

pub fn error_from_io(error: io::Error) -> MoveError {
  match error.raw_os_error() {
    Some(errno) => error_from_errno(errno),
    None => MoveError::new("UNKNOWN", error.to_string()),
  }
}

pub fn path_to_cstring(path: &Path) -> Result<CString, MoveError> {
  CString::new(path.as_os_str().as_bytes())
    .map_err(|_| MoveError::new("EINVAL", "EINVAL: path contains a null byte".into()))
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

/// Whether `source` and `target` name the exact same directory entry, such as `photo.jpg` and
/// `Photo.jpg` on a case-insensitive volume, while still distinguishing two sibling hard links.
pub fn is_same_directory_entry(source: &Path, target: &Path) -> bool {
  let (Ok(src_meta), Ok(dst_meta)) = (fs::symlink_metadata(source), fs::symlink_metadata(target))
  else {
    return false;
  };
  if src_meta.dev() != dst_meta.dev() || src_meta.ino() != dst_meta.ino() {
    return false;
  }
  let (Ok(src_parent), Ok(dst_parent)) = (
    fs::metadata(parent_dir(source)),
    fs::metadata(parent_dir(target)),
  ) else {
    return false;
  };
  if src_parent.dev() != dst_parent.dev() || src_parent.ino() != dst_parent.ino() {
    return false;
  }
  // Directories cannot be hard-linked, and an entry with one link has only one directory entry
  // on the volume, so matching device and inode in the same folder proves both paths point to
  // the same entry (differing only in case or Unicode form).
  if src_meta.is_dir() || src_meta.nlink() == 1 {
    return true;
  }
  // For a hard-linked file, allow only a case-only change of the same name so moving one link
  // onto another link still fails with EEXIST.
  names_match_case_insensitively(source, target)
}

pub fn rename_raw(src: &CString, dst: &CString) -> Result<(), MoveError> {
  let rc = unsafe { libc::rename(src.as_ptr(), dst.as_ptr()) };
  if rc == 0 {
    Ok(())
  } else {
    Err(error_from_io(io::Error::last_os_error()))
  }
}

/// Moves a non-directory entry without replacing `target`, using `linkat` + `unlink` so a
/// concurrent writer creating `target` fails one of the two atomically with `EEXIST`.
fn move_file_fallback(target: &Path, src: &CString, dst: &CString) -> Result<(), MoveError> {
  // Flags = 0 keeps `linkat` from following symlinks, so a symlink moves as itself.
  let rc = unsafe {
    libc::linkat(
      libc::AT_FDCWD,
      src.as_ptr(),
      libc::AT_FDCWD,
      dst.as_ptr(),
      0,
    )
  };
  if rc == 0 {
    let unlinked = unsafe { libc::unlink(src.as_ptr()) };
    if unlinked == 0 {
      return Ok(());
    }
    let unlink_err = io::Error::last_os_error();
    if unlink_err.raw_os_error() != Some(libc::ENOENT) {
      // Roll back the newly created link so a failed unlink does not leave a duplicate behind.
      unsafe { libc::unlink(dst.as_ptr()) };
    }
    return Err(error_from_io(unlink_err));
  }

  let link_err = io::Error::last_os_error();
  let errno = link_err.raw_os_error().unwrap_or(0);
  if errno == libc::EEXIST {
    return Err(error_from_errno(libc::EEXIST));
  }

  // Volumes without hard links (such as exFAT or FAT32) reject `linkat` with ENOTSUP/EPERM,
  // and Linux's `fs.protected_hardlinks` returns EPERM for files owned by another user. Re-check
  // that `target` is still absent before falling back to a plain rename.
  let no_hardlinks = errno == libc::ENOTSUP
    || errno == libc::EOPNOTSUPP
    || errno == libc::ENOSYS
    || errno == libc::EPERM;
  if no_hardlinks {
    match fs::symlink_metadata(target) {
      Ok(_) => return Err(error_from_errno(libc::EEXIST)),
      Err(err) if err.raw_os_error() == Some(libc::ENOENT) => {}
      Err(err) => return Err(error_from_io(err)),
    }
    return rename_raw(src, dst);
  }

  Err(error_from_io(link_err))
}

/// Moves a directory without replacing `target`: first claims `target` atomically with `mkdir`,
/// which fails with `EEXIST` if anything is already there, then renames `source` onto that empty
/// placeholder.
fn move_directory_fallback(target: &Path, src: &CString, dst: &CString) -> Result<(), MoveError> {
  let created = unsafe { libc::mkdir(dst.as_ptr(), 0o700) };
  if created != 0 {
    return Err(error_from_io(io::Error::last_os_error()));
  }

  match rename_raw(src, dst) {
    Ok(()) => Ok(()),
    Err(rename_err) => {
      let removed = unsafe { libc::rmdir(dst.as_ptr()) };
      if removed != 0 {
        let rmdir_err = io::Error::last_os_error();
        let rmdir_errno = rmdir_err.raw_os_error().unwrap_or(0);
        // Something else put entries into `target` before our rename; leave them untouched.
        if rmdir_errno == libc::ENOTEMPTY || rmdir_errno == libc::EEXIST {
          return Err(error_from_errno(libc::EEXIST));
        }
        return Err(rename_err);
      }

      // Some servers (notably Windows SMB) refuse to rename a directory over even an empty
      // directory, returning EEXIST/EACCES/ENOTEMPTY. Because that server refuses to replace
      // existing directories on rename, renaming after removing our empty placeholder stays safe.
      if matches!(rename_err.code, "EEXIST" | "EACCES" | "ENOTEMPTY") {
        return match rename_raw(src, dst) {
          Ok(()) => Ok(()),
          Err(second_err) => {
            if second_err.code == "ENOTDIR" && fs::symlink_metadata(target).is_ok() {
              return Err(error_from_errno(libc::EEXIST));
            }
            Err(second_err)
          }
        };
      }

      Err(rename_err)
    }
  }
}

/// Safe fallback for volumes where the kernel's atomic no-replace rename is unsupported
/// (such as macOS SMB mounts or older Linux filesystems).
pub fn move_without_replacing_fallback(
  source: &Path,
  target: &Path,
  src: &CString,
  dst: &CString,
) -> Result<(), MoveError> {
  let src_meta = fs::symlink_metadata(source).map_err(error_from_io)?;
  match fs::symlink_metadata(target) {
    Ok(_) => {
      if is_same_directory_entry(source, target) {
        return rename_raw(src, dst);
      }
      return Err(error_from_errno(libc::EEXIST));
    }
    Err(err) if err.raw_os_error() == Some(libc::ENOENT) => {}
    Err(err) => return Err(error_from_io(err)),
  }

  if src_meta.is_dir() {
    move_directory_fallback(target, src, dst)
  } else {
    move_file_fallback(target, src, dst)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::{Arc, Barrier};
  use std::thread;

  fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
      "prism-fs-native-unit-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
  }

  fn call_fallback(source: &Path, target: &Path) -> Result<(), MoveError> {
    let src = path_to_cstring(source)?;
    let dst = path_to_cstring(target)?;
    move_without_replacing_fallback(source, target, &src, &dst)
  }

  #[test]
  fn fallback_moves_files_and_refuses_existing_target() {
    let dir = temp_dir("files");
    let first = dir.join("first.jpg");
    let second = dir.join("second.jpg");
    let target = dir.join("moved.jpg");
    fs::write(&first, "one").unwrap();
    fs::write(&second, "two").unwrap();

    call_fallback(&first, &target).unwrap();
    assert!(!first.exists());
    assert_eq!(fs::read_to_string(&target).unwrap(), "one");

    let err = call_fallback(&second, &target).unwrap_err();
    assert_eq!(err.code, "EEXIST");
    assert_eq!(fs::read_to_string(&second).unwrap(), "two");
    assert_eq!(fs::read_to_string(&target).unwrap(), "one");

    fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn fallback_moves_folders_and_refuses_existing_empty_folder() {
    let dir = temp_dir("folders");
    let first = dir.join("first");
    let second = dir.join("second");
    let target = dir.join("moved");
    fs::create_dir(&first).unwrap();
    fs::write(first.join("photo.jpg"), "one").unwrap();
    fs::create_dir(&second).unwrap();
    fs::write(second.join("photo.jpg"), "two").unwrap();
    // Existing empty folder at target must NOT be replaced.
    fs::create_dir(&target).unwrap();

    let err = call_fallback(&first, &target).unwrap_err();
    assert_eq!(err.code, "EEXIST");
    assert!(first.exists());

    fs::remove_dir(&target).unwrap();
    call_fallback(&first, &target).unwrap();
    assert!(!first.exists());
    assert_eq!(fs::read_to_string(target.join("photo.jpg")).unwrap(), "one");

    let err = call_fallback(&second, &target).unwrap_err();
    assert_eq!(err.code, "EEXIST");
    assert_eq!(fs::read_to_string(second.join("photo.jpg")).unwrap(), "two");

    fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn fallback_prevents_overwrites_when_two_writers_race() {
    let dir = temp_dir("race");
    for round in 0..40 {
      let a = dir.join(format!("a-{round}.jpg"));
      let b = dir.join(format!("b-{round}.jpg"));
      let target = dir.join(format!("target-{round}.jpg"));
      fs::write(&a, "from-a").unwrap();
      fs::write(&b, "from-b").unwrap();

      let barrier = Arc::new(Barrier::new(2));
      let t1 = {
        let barrier = Arc::clone(&barrier);
        let a = a.clone();
        let target = target.clone();
        thread::spawn(move || {
          barrier.wait();
          call_fallback(&a, &target)
        })
      };
      let t2 = {
        let barrier = Arc::clone(&barrier);
        let b = b.clone();
        let target = target.clone();
        thread::spawn(move || {
          barrier.wait();
          call_fallback(&b, &target)
        })
      };

      let r1 = t1.join().unwrap();
      let r2 = t2.join().unwrap();
      match (r1, r2) {
        (Ok(()), Err(err)) => {
          assert_eq!(err.code, "EEXIST");
          assert_eq!(fs::read_to_string(&target).unwrap(), "from-a");
          assert_eq!(fs::read_to_string(&b).unwrap(), "from-b");
        }
        (Err(err), Ok(())) => {
          assert_eq!(err.code, "EEXIST");
          assert_eq!(fs::read_to_string(&target).unwrap(), "from-b");
          assert_eq!(fs::read_to_string(&a).unwrap(), "from-a");
        }
        other => panic!("expected exactly one winner and one EEXIST, got: {other:?}"),
      }
    }

    fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn fallback_prevents_folder_overwrites_when_two_writers_race() {
    let dir = temp_dir("folder-race");
    for round in 0..40 {
      let a = dir.join(format!("dir-a-{round}"));
      let b = dir.join(format!("dir-b-{round}"));
      let target = dir.join(format!("dir-target-{round}"));
      fs::create_dir(&a).unwrap();
      fs::write(a.join("file.txt"), "from-a").unwrap();
      fs::create_dir(&b).unwrap();
      fs::write(b.join("file.txt"), "from-b").unwrap();

      let barrier = Arc::new(Barrier::new(2));
      let t1 = {
        let barrier = Arc::clone(&barrier);
        let a = a.clone();
        let target = target.clone();
        thread::spawn(move || {
          barrier.wait();
          call_fallback(&a, &target)
        })
      };
      let t2 = {
        let barrier = Arc::clone(&barrier);
        let b = b.clone();
        let target = target.clone();
        thread::spawn(move || {
          barrier.wait();
          call_fallback(&b, &target)
        })
      };

      let r1 = t1.join().unwrap();
      let r2 = t2.join().unwrap();
      match (r1, r2) {
        (Ok(()), Err(err)) => {
          assert_eq!(err.code, "EEXIST");
          assert_eq!(
            fs::read_to_string(target.join("file.txt")).unwrap(),
            "from-a"
          );
          assert_eq!(fs::read_to_string(b.join("file.txt")).unwrap(), "from-b");
        }
        (Err(err), Ok(())) => {
          assert_eq!(err.code, "EEXIST");
          assert_eq!(
            fs::read_to_string(target.join("file.txt")).unwrap(),
            "from-b"
          );
          assert_eq!(fs::read_to_string(a.join("file.txt")).unwrap(), "from-a");
        }
        other => panic!("expected exactly one winner and one EEXIST, got: {other:?}"),
      }
    }

    fs::remove_dir_all(&dir).unwrap();
  }
}
