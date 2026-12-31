//! Turns libjpeg's errors into Rust's.
//!
//! On an error, such as a damaged file, libjpeg calls a function that must never return, and the one
//! it comes with ends the whole process. The one here unwinds instead, as a panic does, out through
//! libjpeg's own code and up to `catch_libjpeg_error`. The `unwinding` feature of `mozjpeg-sys`
//! compiles that C code so that this is safe.

use mozjpeg_sys::{jpeg_common_struct, jpeg_error_mgr, jpeg_std_error};
use std::ffi::c_int;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};

/// What travels up through libjpeg's code when it gives up.
struct LibjpegError {
  /// Which of the messages in libjpeg's `jerror.h` it is.
  code: c_int,
}

/// Runs `work`, whose calls to libjpeg use `unwinding_errors`, and gives back an error of libjpeg's as
/// an ordinary one.
pub fn catch_libjpeg_error<T>(work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
  catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|panic| match panic.downcast() {
    Ok(error) => {
      let LibjpegError { code } = *error;
      Err(format!("libjpeg gave up with error {code}."))
    }
    // A mistake in our own code, which isn't for this function to hide.
    Err(panic) => resume_unwind(panic),
  })
}

/// Settings that make libjpeg unwind on an error, and keep its warnings to itself.
pub fn unwinding_errors() -> jpeg_error_mgr {
  // SAFETY: all of the struct's fields can be 0, and `jpeg_std_error` then fills them in.
  let mut errors = unsafe { std::mem::zeroed() };
  unsafe { jpeg_std_error(&mut errors) };
  errors.error_exit = Some(unwind);
  errors.output_message = Some(ignore_message);
  errors
}

unsafe extern "C-unwind" fn unwind(info: &mut jpeg_common_struct) {
  // SAFETY: libjpeg calls this with the settings it was given, which outlive the call.
  let code = unsafe { (*info.err).msg_code };
  // Unlike `panic!`, this prints nothing.
  resume_unwind(Box::new(LibjpegError { code }));
}

/// libjpeg would print its warnings, such as that a file ends early, which nobody would see.
unsafe extern "C-unwind" fn ignore_message(_info: &mut jpeg_common_struct) {}
