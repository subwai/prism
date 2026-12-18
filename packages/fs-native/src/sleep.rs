//! Operating-system idle sleep prevention while still allowing the display to turn off.
//!
//! - Windows uses a kernel power request (`PowerCreateRequest` +
//!   `PowerSetRequest(PowerRequestSystemRequired)`), which is process-wide rather than
//!   thread-affine and works both in interactive sessions and inside a `LocalService` Windows
//!   Service when nobody is signed in.
//! - macOS uses an IOKit power assertion (`IOPMAssertionCreateWithName` with
//!   `PreventUserIdleSystemSleep`).
//! - Linux returns an inactive no-op guard (`isActive === false`).

use crate::FsFailure;
use napi_derive::napi;

/// Default label sent to the operating system when the caller passes an empty or blank reason.
const DEFAULT_REASON: &str = "Prism Host";

/// Cleans `reason` so the operating system always receives a readable, non-empty label with no
/// embedded NUL characters (which would cut a Windows UTF-16 string short).
fn normalize_reason(reason: &str) -> String {
  let without_nul: String = reason.chars().filter(|&ch| ch != '\0').collect();
  let trimmed = without_nul.trim();
  if trimmed.is_empty() {
    DEFAULT_REASON.to_string()
  } else {
    trimmed.to_string()
  }
}

/// An active operating-system request to keep the computer awake while still allowing the display
/// to turn off.
///
/// Dropping this handle releases the OS request automatically even if JavaScript never calls
/// `release()`.
#[napi]
pub struct SystemSleepGuard {
  assertion: Option<PlatformSleepAssertion>,
}

#[napi]
impl SystemSleepGuard {
  /// `true` while this guard holds an active OS sleep-prevention request; `false` after `release()`
  /// or on platforms where no OS request is acquired (Linux).
  #[napi(getter)]
  pub fn is_active(&self) -> bool {
    self.assertion.is_some()
  }

  /// Releases the OS sleep-prevention request. Calling it again does nothing.
  #[napi]
  pub fn release(&mut self) {
    drop(self.assertion.take());
  }
}

/// What `prevent_system_sleep` returns across the native boundary: the new guard, or why the
/// operating system refused the request. Only goes to JavaScript, as a class instance can't be
/// read back from a plain object.
#[napi(object, object_from_js = false)]
pub struct PreventSystemSleepResult {
  /// The active sleep guard (or an inactive no-op guard on Linux) on success.
  pub guard: Option<SystemSleepGuard>,
  /// Structured error when the operating system failed to create or activate the request.
  pub error: Option<FsFailure>,
}

/// Acquires an operating-system request that prevents idle system sleep while still allowing the
/// display to turn off.
#[napi]
pub fn prevent_system_sleep(reason: String) -> PreventSystemSleepResult {
  let normalized = normalize_reason(&reason);
  match acquire_sleep_assertion(&normalized) {
    Ok(assertion) => PreventSystemSleepResult {
      guard: Some(SystemSleepGuard { assertion }),
      error: None,
    },
    Err(error) => PreventSystemSleepResult {
      guard: None,
      error: Some(error.into()),
    },
  }
}

#[cfg(target_os = "windows")]
mod platform {
  use crate::FsError;
  use windows::Win32::Foundation::{CloseHandle, HANDLE, WIN32_ERROR};
  use windows::Win32::System::Power::{
    PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest,
  };
  use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
  use windows::Win32::System::Threading::{
    POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
  };
  use windows_core::PWSTR;

  pub(super) struct PlatformSleepAssertion {
    handle: HANDLE,
  }

  impl Drop for PlatformSleepAssertion {
    fn drop(&mut self) {
      unsafe {
        let _ = PowerClearRequest(self.handle, PowerRequestSystemRequired);
        let _ = CloseHandle(self.handle);
      }
    }
  }

  fn error_from_windows(error: windows_core::Error) -> FsError {
    match WIN32_ERROR::from_error(&error) {
      Some(code) => crate::windows::error_from_win32(code.0),
      None => FsError::new("UNKNOWN", format!("UNKNOWN: {error}")),
    }
  }

  pub(super) fn acquire_sleep_assertion(
    reason: &str,
  ) -> Result<Option<PlatformSleepAssertion>, FsError> {
    // Keep the null-terminated UTF-16 buffer alive across `PowerCreateRequest`, which copies the
    // reason string into the kernel power request object before returning.
    let mut wide_reason: Vec<u16> = reason.encode_utf16().chain(std::iter::once(0)).collect();
    let context = REASON_CONTEXT {
      Version: POWER_REQUEST_CONTEXT_VERSION,
      Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
      Reason: REASON_CONTEXT_0 {
        SimpleReasonString: PWSTR::from_raw(wide_reason.as_mut_ptr()),
      },
    };
    let handle = unsafe { PowerCreateRequest(&context) }.map_err(error_from_windows)?;
    if let Err(error) = unsafe { PowerSetRequest(handle, PowerRequestSystemRequired) } {
      unsafe {
        let _ = CloseHandle(handle);
      }
      return Err(error_from_windows(error));
    }
    Ok(Some(PlatformSleepAssertion { handle }))
  }
}

#[cfg(target_os = "macos")]
mod platform {
  use crate::FsError;
  use std::ffi::c_void;

  type CFTypeRef = *const c_void;
  type CFStringRef = *const c_void;
  type CFAllocatorRef = *const c_void;
  type CFIndex = isize;
  type CFStringEncoding = u32;
  type IOPMAssertionID = u32;
  type IOPMAssertionLevel = u32;
  type IOReturn = i32;

  const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
  const K_IOPM_ASSERTION_LEVEL_ON: IOPMAssertionLevel = 255;
  const K_IO_RETURN_SUCCESS: IOReturn = 0;
  const PREVENT_USER_IDLE_SYSTEM_SLEEP: &str = "PreventUserIdleSystemSleep";
  /// `IOPMAssertionCreateWithName` documents a 128-character limit on assertion names.
  const MAX_ASSERTION_NAME_CHARS: usize = 128;

  unsafe extern "C" {
    fn CFStringCreateWithBytes(
      alloc: CFAllocatorRef,
      bytes: *const u8,
      num_bytes: CFIndex,
      encoding: CFStringEncoding,
      is_external_representation: u8,
    ) -> CFStringRef;
    fn CFRelease(cf: CFTypeRef);
    fn IOPMAssertionCreateWithName(
      assertion_type: CFStringRef,
      assertion_level: IOPMAssertionLevel,
      assertion_name: CFStringRef,
      assertion_id: *mut IOPMAssertionID,
    ) -> IOReturn;
    fn IOPMAssertionRelease(assertion_id: IOPMAssertionID) -> IOReturn;
  }

  /// Releases a CoreFoundation string when dropped so neither success nor error paths can leak it.
  struct OwnedCfString(CFStringRef);

  impl OwnedCfString {
    fn from_str(text: &str) -> Result<Self, FsError> {
      let bytes = text.as_bytes();
      let len = CFIndex::try_from(bytes.len())
        .map_err(|_| FsError::new("EINVAL", "EINVAL: sleep reason is too long".into()))?;
      let raw = unsafe {
        CFStringCreateWithBytes(
          std::ptr::null(),
          bytes.as_ptr(),
          len,
          K_CF_STRING_ENCODING_UTF8,
          0,
        )
      };
      if raw.is_null() {
        return Err(FsError::new(
          "ENOMEM",
          "ENOMEM: failed to allocate CoreFoundation string".into(),
        ));
      }
      Ok(Self(raw))
    }

    fn as_raw(&self) -> CFStringRef {
      self.0
    }
  }

  impl Drop for OwnedCfString {
    fn drop(&mut self) {
      unsafe {
        CFRelease(self.0);
      }
    }
  }

  pub(super) struct PlatformSleepAssertion {
    id: IOPMAssertionID,
  }

  impl Drop for PlatformSleepAssertion {
    fn drop(&mut self) {
      unsafe {
        let _ = IOPMAssertionRelease(self.id);
      }
    }
  }

  pub(super) fn acquire_sleep_assertion(
    reason: &str,
  ) -> Result<Option<PlatformSleepAssertion>, FsError> {
    let capped_reason: String = reason.chars().take(MAX_ASSERTION_NAME_CHARS).collect();
    let assertion_type = OwnedCfString::from_str(PREVENT_USER_IDLE_SYSTEM_SLEEP)?;
    let assertion_name = OwnedCfString::from_str(&capped_reason)?;
    let mut assertion_id: IOPMAssertionID = 0;
    let status = unsafe {
      IOPMAssertionCreateWithName(
        assertion_type.as_raw(),
        K_IOPM_ASSERTION_LEVEL_ON,
        assertion_name.as_raw(),
        &mut assertion_id,
      )
    };
    if status != K_IO_RETURN_SUCCESS {
      return Err(FsError::new(
        "EIO",
        format!(
          "EIO: IOPMAssertionCreateWithName failed with IOReturn 0x{:08x}",
          status as u32
        ),
      ));
    }
    Ok(Some(PlatformSleepAssertion { id: assertion_id }))
  }
}

#[cfg(target_os = "linux")]
mod platform {
  use crate::FsError;

  pub(super) enum PlatformSleepAssertion {}

  pub(super) fn acquire_sleep_assertion(
    _reason: &str,
  ) -> Result<Option<PlatformSleepAssertion>, FsError> {
    Ok(None)
  }
}

use platform::{PlatformSleepAssertion, acquire_sleep_assertion};

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn normalizes_empty_whitespace_and_nul_reasons() {
    assert_eq!(
      normalize_reason("Prism Host indexing"),
      "Prism Host indexing"
    );
    assert_eq!(normalize_reason("  Prism Host  "), "Prism Host");
    assert_eq!(normalize_reason(""), DEFAULT_REASON);
    assert_eq!(normalize_reason("   \t\n  "), DEFAULT_REASON);
    assert_eq!(normalize_reason("\0\0"), DEFAULT_REASON);
    assert_eq!(normalize_reason("Prism\0Host"), "PrismHost");
  }

  #[test]
  fn acquires_and_releases_guard_idempotently() {
    let mut guard = SystemSleepGuard {
      assertion: acquire_sleep_assertion("Prism Host unit test").expect("acquire assertion"),
    };
    let expected_active = cfg!(any(target_os = "windows", target_os = "macos"));
    assert_eq!(guard.is_active(), expected_active);
    guard.release();
    assert!(!guard.is_active());
    guard.release();
    assert!(!guard.is_active());
  }
}
