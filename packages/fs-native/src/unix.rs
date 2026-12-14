//! Shared POSIX helpers for macOS and Linux: errno mapping, same-entry detection for case-only
//! renames, the fallback path used on filesystems that lack an atomic no-replace rename,
//! directory listing via `opendir` + `fstatat`, and opening a file for a short write.

use crate::{DirectoryEntry, EntryKind, FsError};
use std::ffi::{CStr, CString};
use std::fs;
use std::io;
use std::mem::MaybeUninit;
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
    libc::ENOTTY => "ENOTTY",
    libc::EBADF => "EBADF",
    // On macOS, EOPNOTSUPP (102) is distinct from ENOTSUP (45); on Linux they share one value.
    #[cfg(target_os = "macos")]
    libc::EOPNOTSUPP => "ENOTSUP",
    _ => "UNKNOWN",
  }
}

pub fn error_from_errno(errno: i32) -> FsError {
  let code = errno_code(errno);
  let io_error = io::Error::from_raw_os_error(errno);
  FsError::new(code, format!("{code}: {io_error}"))
}

pub fn error_from_io(error: io::Error) -> FsError {
  match error.raw_os_error() {
    Some(errno) => error_from_errno(errno),
    None => FsError::new("UNKNOWN", error.to_string()),
  }
}

pub fn path_to_cstring(path: &Path) -> Result<CString, FsError> {
  CString::new(path.as_os_str().as_bytes())
    .map_err(|_| FsError::new("EINVAL", "EINVAL: path contains a null byte".into()))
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

pub fn rename_raw(src: &CString, dst: &CString) -> Result<(), FsError> {
  let rc = unsafe { libc::rename(src.as_ptr(), dst.as_ptr()) };
  if rc == 0 {
    Ok(())
  } else {
    Err(error_from_io(io::Error::last_os_error()))
  }
}

/// Moves a non-directory entry without replacing `target`, using `linkat` + `unlink` so a
/// concurrent writer creating `target` fails one of the two atomically with `EEXIST`.
fn move_file_fallback(target: &Path, src: &CString, dst: &CString) -> Result<(), FsError> {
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
fn move_directory_fallback(target: &Path, src: &CString, dst: &CString) -> Result<(), FsError> {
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
) -> Result<(), FsError> {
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

/// Closes a POSIX `DIR *` stream when dropped.
struct OwnedDir(*mut libc::DIR);

impl Drop for OwnedDir {
  fn drop(&mut self) {
    unsafe {
      libc::closedir(self.0);
    }
  }
}

/// Resets thread-local `errno` to `0` before calling `readdir`, because `readdir` returns `NULL`
/// for both end-of-directory (leaving `errno` at `0`) and real read failures (setting `errno`).
fn clear_errno() {
  #[cfg(target_os = "macos")]
  unsafe {
    *libc::__error() = 0;
  }
  #[cfg(target_os = "linux")]
  unsafe {
    *libc::__errno_location() = 0;
  }
}

fn entry_kind_from_mode(mode: libc::mode_t) -> EntryKind {
  match mode & libc::S_IFMT {
    libc::S_IFREG => EntryKind::File,
    libc::S_IFDIR => EntryKind::Directory,
    libc::S_IFLNK => EntryKind::Symlink,
    _ => EntryKind::Other,
  }
}

/// Lists direct children of `dir` with their kind, size, modified time, and inode (`file_id`).
///
/// Uses `fstatat` relative to the open directory handle (`dirfd`) with `AT_SYMLINK_NOFOLLOW`,
/// avoiding repeated full-path lookups and returning information for symlinks themselves rather
/// than their targets.
pub fn list_directory(dir: &Path) -> Result<Vec<DirectoryEntry>, FsError> {
  let c_dir = path_to_cstring(dir)?;
  let raw_dir = unsafe { libc::opendir(c_dir.as_ptr()) };
  if raw_dir.is_null() {
    return Err(error_from_io(io::Error::last_os_error()));
  }
  let dir_handle = OwnedDir(raw_dir);
  let dir_fd = unsafe { libc::dirfd(dir_handle.0) };
  if dir_fd < 0 {
    return Err(error_from_io(io::Error::last_os_error()));
  }

  let mut entries = Vec::new();
  loop {
    clear_errno();
    let dirent = unsafe { libc::readdir(dir_handle.0) };
    if dirent.is_null() {
      let err = io::Error::last_os_error();
      if let Some(errno) = err.raw_os_error()
        && errno != 0
      {
        return Err(error_from_errno(errno));
      }
      break;
    }

    let name_cstr = unsafe { CStr::from_ptr((*dirent).d_name.as_ptr()) };
    let name_bytes = name_cstr.to_bytes();
    if name_bytes == b"." || name_bytes == b".." {
      continue;
    }

    let mut stat_buf = MaybeUninit::<libc::stat>::uninit();
    let rc = unsafe {
      libc::fstatat(
        dir_fd,
        name_cstr.as_ptr(),
        stat_buf.as_mut_ptr(),
        libc::AT_SYMLINK_NOFOLLOW,
      )
    };
    if rc != 0 {
      let err = io::Error::last_os_error();
      // Skip entries removed between `readdir` and `fstatat` (or SMB names macOS cannot look up).
      if err.raw_os_error() == Some(libc::ENOENT) {
        continue;
      }
      return Err(error_from_io(err));
    }

    let st = unsafe { stat_buf.assume_init() };
    let kind = entry_kind_from_mode(st.st_mode);
    let size = if kind == EntryKind::File {
      st.st_size.max(0) as f64
    } else {
      0.0
    };
    let mtime_ms = (st.st_mtime as f64) * 1000.0 + (st.st_mtime_nsec as f64) / 1_000_000.0;
    let file_id = Some((st.st_ino as u64).to_string());

    entries.push(DirectoryEntry {
      name: name_cstr.to_string_lossy().into_owned(),
      kind,
      size,
      mtime_ms,
      file_id,
    });
  }

  Ok(entries)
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

  fn call_fallback(source: &Path, target: &Path) -> Result<(), FsError> {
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

  #[test]
  fn lists_files_folders_symlinks_and_other_entries() {
    let dir = temp_dir("list");
    let file = dir.join("photo.jpg");
    let folder = dir.join("Trips");
    let link = dir.join("link.jpg");
    let unicode = dir.join("café-🌅.jpg");
    let fifo = dir.join("pipe.fifo");

    fs::write(&file, b"hello world").unwrap();
    fs::create_dir(&folder).unwrap();
    std::os::unix::fs::symlink("photo.jpg", &link).unwrap();
    fs::write(&unicode, b"sun").unwrap();
    let c_fifo = path_to_cstring(&fifo).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);

    let entries = list_directory(&dir).unwrap();
    let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
    assert!(!names.contains(&"."));
    assert!(!names.contains(&".."));
    assert_eq!(entries.len(), 5);

    let find = |name: &str| entries.iter().find(|entry| entry.name == name).unwrap();
    let file_entry = find("photo.jpg");
    assert_eq!(file_entry.kind, EntryKind::File);
    assert_eq!(file_entry.size, 11.0);
    assert!(file_entry.mtime_ms > 0.0);
    assert_eq!(
      file_entry.file_id.as_deref(),
      Some(
        fs::symlink_metadata(&file)
          .unwrap()
          .ino()
          .to_string()
          .as_str()
      )
    );

    let folder_entry = find("Trips");
    assert_eq!(folder_entry.kind, EntryKind::Directory);
    assert_eq!(folder_entry.size, 0.0);
    assert_eq!(
      folder_entry.file_id.as_deref(),
      Some(
        fs::symlink_metadata(&folder)
          .unwrap()
          .ino()
          .to_string()
          .as_str()
      )
    );

    let link_entry = find("link.jpg");
    assert_eq!(link_entry.kind, EntryKind::Symlink);
    assert_eq!(link_entry.size, 0.0);
    assert_eq!(
      link_entry.file_id.as_deref(),
      Some(
        fs::symlink_metadata(&link)
          .unwrap()
          .ino()
          .to_string()
          .as_str()
      )
    );

    let unicode_entry = find("café-🌅.jpg");
    assert_eq!(unicode_entry.kind, EntryKind::File);
    assert_eq!(unicode_entry.size, 3.0);

    let fifo_entry = find("pipe.fifo");
    assert_eq!(fifo_entry.kind, EntryKind::Other);
    assert_eq!(fifo_entry.size, 0.0);

    let missing_err = list_directory(&dir.join("missing")).unwrap_err();
    assert_eq!(missing_err.code, "ENOENT");

    let not_dir_err = list_directory(&file).unwrap_err();
    assert_eq!(not_dir_err.code, "ENOTDIR");

    fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn volume_identity_is_stable_and_distinguishes_folders() {
    let dir = temp_dir("volume-id");
    let first = dir.join("first");
    let second = dir.join("second");
    fs::create_dir(&first).unwrap();
    fs::create_dir(&second).unwrap();

    let id_a = crate::system::volume_identity(&first).unwrap();
    let id_a_again = crate::system::volume_identity(&first).unwrap();
    let id_b = crate::system::volume_identity(&second).unwrap();

    assert_eq!(id_a, id_a_again);
    assert!(!id_a.volume_id.is_empty());
    assert_eq!(id_a.volume_id, id_b.volume_id);
    assert_ne!(id_a.root_file_id, id_b.root_file_id);
    assert_eq!(
      id_a.root_file_id,
      fs::symlink_metadata(&first).unwrap().ino().to_string()
    );

    let missing_err = crate::system::volume_identity(&dir.join("missing")).unwrap_err();
    assert_eq!(missing_err.code, "ENOENT");

    fs::remove_dir_all(&dir).unwrap();
  }
}

/// Opens `path` to read and write, for one short write.
///
/// macOS and Linux have no lock that other writers must respect: `flock` and `fcntl` locks are
/// only advisory, so another program that doesn't ask for one writes anyway. On an SMB mount,
/// macOS would also turn such a lock into a lock on the server that stops the host's own reads,
/// which a share connection must never do. So this is a plain open, and a Mac colliding with a
/// Windows host's write is told so by the host's open instead (see `windows.rs`).
pub fn open_with_write_lock(path: &Path) -> Result<fs::File, FsError> {
  fs::OpenOptions::new()
    .read(true)
    .write(true)
    .open(path)
    .map_err(error_from_io)
}

/// Waits until the disk holds the names in `folder`, such as a file just moved into it, by
/// syncing the open folder; see `sync_folder`.
pub fn flush_folder(folder: &Path) -> Result<(), FsError> {
  let handle = fs::File::open(folder).map_err(error_from_io)?;
  sync_folder(&handle).map_err(error_from_io)
}

/// On macOS, `F_FULLFSYNC`, which also makes the drive write out its own cache. A filesystem that
/// can't do that for a folder refuses it: Apple's SMB client does, as only the server can commit
/// a rename on a share. A plain `fsync` is then the most it can do, and the SMB client answers it
/// at once. Rust's `sync_all` is `F_FULLFSYNC` alone, so this falls back by hand, as SQLite does.
#[cfg(target_os = "macos")]
fn sync_folder(handle: &fs::File) -> io::Result<()> {
  use std::os::fd::AsRawFd;
  let fd = handle.as_raw_fd();
  if unsafe { libc::fcntl(fd, libc::F_FULLFSYNC) } != -1 {
    return Ok(());
  }
  if unsafe { libc::fsync(fd) } == 0 {
    return Ok(());
  }
  Err(io::Error::last_os_error())
}

/// On Linux, a plain `fsync`, which is what Rust's `sync_all` is there.
#[cfg(not(target_os = "macos"))]
fn sync_folder(handle: &fs::File) -> io::Result<()> {
  handle.sync_all()
}

/// The inode of the open `file`, as an exact decimal string.
pub fn file_id_of_open_file(file: &fs::File) -> Result<String, FsError> {
  Ok(file.metadata().map_err(error_from_io)?.ino().to_string())
}

/// The inode of the file at `path`, without following a symbolic link, as an exact decimal
/// string.
pub fn file_id(path: &Path) -> Result<String, FsError> {
  Ok(
    fs::symlink_metadata(path)
      .map_err(error_from_io)?
      .ino()
      .to_string(),
  )
}
