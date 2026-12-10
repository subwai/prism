//! Native file-system calls that Node's `node:fs` cannot perform safely across platforms.
//! Each call runs on libuv's thread pool so slow network shares never stall the worker's
//! JavaScript event loop.

use napi::{Env, Result, Task};
use napi_derive::napi;
use std::path::PathBuf;

#[cfg(unix)]
mod unix;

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
/// standard `Error` carrying the POSIX/Node errno `code` (such as `EEXIST` or `ENOENT`).
#[derive(Debug)]
pub(crate) struct MoveError {
  pub code: &'static str,
  pub message: String,
}

impl MoveError {
  pub fn new(code: &'static str, message: String) -> Self {
    Self { code, message }
  }
}

/// The failure payload handed to `index.js` when the system refuses a move.
#[napi(object)]
pub struct MoveFailure {
  /// Standard POSIX/Node error code, such as `EEXIST` or `ENOENT`.
  pub code: String,
  /// System-supplied error message prefixed with the code.
  pub message: String,
}

pub struct Moving {
  source: PathBuf,
  target: PathBuf,
}

impl Task for Moving {
  type Output = Option<MoveFailure>;
  type JsValue = Option<MoveFailure>;

  fn compute(&mut self) -> Result<Option<MoveFailure>> {
    match system::move_without_replacing(&self.source, &self.target) {
      Ok(()) => Ok(None),
      Err(error) => Ok(Some(MoveFailure {
        code: error.code.to_string(),
        message: error.message,
      })),
    }
  }

  fn resolve(&mut self, _env: Env, output: Option<MoveFailure>) -> Result<Option<MoveFailure>> {
    Ok(output)
  }
}

/// Moves `source` to `target` without replacing an existing entry. Resolves with `null` on
/// success, or with a `MoveFailure` describing the system error code and message.
#[napi]
pub fn move_without_replacing(
  source: String,
  target: String,
) -> napi::bindgen_prelude::AsyncTask<Moving> {
  napi::bindgen_prelude::AsyncTask::new(Moving {
    source: source.into(),
    target: target.into(),
  })
}
