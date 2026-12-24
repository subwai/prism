//! Operating-system user authentication for unlocking hidden folders.
//!
//! - macOS uses `LocalAuthentication.framework` (`LAContext`) with
//!   `LAPolicyDeviceOwnerAuthentication`, which supports Touch ID, Apple Watch, and falls back to
//!   the Mac's login password (including on Macs without Touch ID).
//! - Windows uses WinRT `Windows.Security.Credentials.UI.UserConsentVerifier`, which supports
//!   Windows Hello, PIN, and account password.
//! - Linux reports system authentication unavailable so Prism uses a preset code instead.

use napi::bindgen_prelude::AsyncTask;
use napi::{Env, Result, Task};
use napi_derive::napi;

/// Default reason shown in the OS prompt when the caller passes an empty or blank string.
const DEFAULT_REASON: &str = "Unlock hidden folders in Prism";

/// Cleans `reason` so the operating system always receives a readable label without NUL bytes.
fn normalize_reason(reason: &str) -> String {
  let without_nul: String = reason.chars().filter(|&ch| ch != '\0').collect();
  let trimmed = without_nul.trim();
  if trimmed.is_empty() {
    DEFAULT_REASON.to_string()
  } else {
    trimmed.to_string()
  }
}

/// Outcome of a system user authentication prompt, returned across the native boundary.
#[napi(object)]
#[derive(Debug, Eq, PartialEq)]
pub struct AuthOutcome {
  /// `true` when the operating system verified the user.
  pub authenticated: bool,
  /// `true` when the user dismissed or cancelled the system prompt.
  pub cancelled: bool,
  /// Human-readable reason when authentication failed or is unavailable; absent on success/cancel.
  pub error: Option<String>,
}

/// Whether this computer can verify the signed-in user through the operating system.
#[napi]
pub fn can_authenticate_user() -> bool {
  platform::can_authenticate_user()
}

pub struct AuthenticatingUser {
  reason: String,
}

impl Task for AuthenticatingUser {
  type Output = AuthOutcome;
  type JsValue = AuthOutcome;

  fn compute(&mut self) -> Result<AuthOutcome> {
    Ok(platform::authenticate_user(&self.reason))
  }

  fn resolve(&mut self, _env: Env, output: AuthOutcome) -> Result<AuthOutcome> {
    Ok(output)
  }
}

/// Prompts the user to authenticate with the operating system (Touch ID / Mac password on macOS,
/// Windows Hello / password on Windows) on libuv's worker pool so JavaScript never blocks.
#[napi]
pub fn authenticate_user(reason: String) -> AsyncTask<AuthenticatingUser> {
  AsyncTask::new(AuthenticatingUser {
    reason: normalize_reason(&reason),
  })
}

#[cfg(target_os = "macos")]
mod platform {
  use super::AuthOutcome;
  use block2::RcBlock;
  use objc2::rc::{Retained, autoreleasepool};
  use objc2::runtime::{AnyClass, AnyObject, Bool};
  use objc2::{msg_send};
  use objc2_foundation::{NSError, NSString};
  use std::sync::{Mutex, mpsc};

  /// `LAPolicyDeviceOwnerAuthentication`: biometrics (Touch ID / Apple Watch) with automatic
  /// fallback to the Mac's login password, and password-only on Macs without biometrics.
  const LA_POLICY_DEVICE_OWNER_AUTHENTICATION: isize = 2;

  /// `LAError` codes from `LocalAuthentication/LAError.h`.
  const LA_ERROR_AUTHENTICATION_FAILED: isize = -1;
  const LA_ERROR_USER_CANCEL: isize = -2;
  const LA_ERROR_SYSTEM_CANCEL: isize = -4;
  const LA_ERROR_APP_CANCEL: isize = -9;

  fn create_context() -> Option<Retained<AnyObject>> {
    let cls = AnyClass::get(c"LAContext")?;
    unsafe {
      let allocated: *mut AnyObject = msg_send![cls, alloc];
      if allocated.is_null() {
        return None;
      }
      let initialized: *mut AnyObject = msg_send![allocated, init];
      Retained::from_raw(initialized)
    }
  }

  fn invalidate_context(ctx: &AnyObject) {
    unsafe {
      let _: () = msg_send![ctx, invalidate];
    }
  }

  pub(super) fn can_authenticate_user() -> bool {
    autoreleasepool(|_| {
      let Some(ctx) = create_context() else {
        return false;
      };
      let mut error: *mut NSError = std::ptr::null_mut();
      let can_evaluate: Bool = unsafe {
        msg_send![
          &*ctx,
          canEvaluatePolicy: LA_POLICY_DEVICE_OWNER_AUTHENTICATION,
          error: &mut error
        ]
      };
      invalidate_context(&ctx);
      can_evaluate.as_bool()
    })
  }

  pub(super) fn map_error(code: isize, description: String) -> AuthOutcome {
    match code {
      LA_ERROR_USER_CANCEL | LA_ERROR_SYSTEM_CANCEL | LA_ERROR_APP_CANCEL => AuthOutcome {
        authenticated: false,
        cancelled: true,
        error: None,
      },
      LA_ERROR_AUTHENTICATION_FAILED => AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some("Authentication failed.".to_string()),
      },
      _ => AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some(if description.is_empty() {
          "Could not authenticate with macOS.".to_string()
        } else {
          description
        }),
      },
    }
  }

  pub(super) fn authenticate_user(reason: &str) -> AuthOutcome {
    autoreleasepool(|_| {
      let Some(ctx) = create_context() else {
        return AuthOutcome {
          authenticated: false,
          cancelled: false,
          error: Some("System authentication is not available on this Mac.".to_string()),
        };
      };

      let mut check_error: *mut NSError = std::ptr::null_mut();
      let can_evaluate: Bool = unsafe {
        msg_send![
          &*ctx,
          canEvaluatePolicy: LA_POLICY_DEVICE_OWNER_AUTHENTICATION,
          error: &mut check_error
        ]
      };
      if !can_evaluate.as_bool() {
        let description = if check_error.is_null() {
          "System authentication is not available on this Mac.".to_string()
        } else {
          unsafe { (*check_error).localizedDescription().to_string() }
        };
        invalidate_context(&ctx);
        return AuthOutcome {
          authenticated: false,
          cancelled: false,
          error: Some(description),
        };
      }

      let (tx, rx) = mpsc::channel::<AuthOutcome>();
      let sender = Mutex::new(Some(tx));
      let reply = RcBlock::new(move |success: Bool, error: *mut NSError| {
        let outcome = if success.as_bool() {
          AuthOutcome {
            authenticated: true,
            cancelled: false,
            error: None,
          }
        } else if error.is_null() {
          AuthOutcome {
            authenticated: false,
            cancelled: false,
            error: Some("Authentication failed.".to_string()),
          }
        } else {
          let (code, description) = unsafe {
            let err = &*error;
            (err.code(), err.localizedDescription().to_string())
          };
          map_error(code, description)
        };
        if let Ok(mut guard) = sender.lock() {
          if let Some(tx) = guard.take() {
            let _ = tx.send(outcome);
          }
        }
      });

      let ns_reason = NSString::from_str(reason);
      unsafe {
        let _: () = msg_send![
          &*ctx,
          evaluatePolicy: LA_POLICY_DEVICE_OWNER_AUTHENTICATION,
          localizedReason: &*ns_reason,
          reply: &*reply
        ];
      }

      let outcome = rx.recv().unwrap_or_else(|_| AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some("Authentication did not complete.".to_string()),
      });
      invalidate_context(&ctx);
      outcome
    })
  }
}

#[cfg(target_os = "windows")]
mod platform {
  use super::AuthOutcome;
  use windows::Security::Credentials::UI::{
    UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
  };
  use windows_core::HSTRING;

  pub(super) fn can_authenticate_user() -> bool {
    let Ok(op) = UserConsentVerifier::CheckAvailabilityAsync() else {
      return false;
    };
    matches!(op.join(), Ok(UserConsentVerifierAvailability::Available))
  }

  pub(super) fn authenticate_user(reason: &str) -> AuthOutcome {
    if !can_authenticate_user() {
      return AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some("Windows Hello or password verification is not available on this computer.".to_string()),
      };
    }
    let message = HSTRING::from(reason);
    let op = match UserConsentVerifier::RequestVerificationAsync(&message) {
      Ok(op) => op,
      Err(error) => {
        return AuthOutcome {
          authenticated: false,
          cancelled: false,
          error: Some(error.to_string()),
        };
      }
    };
    match op.join() {
      Ok(UserConsentVerificationResult::Verified) => AuthOutcome {
        authenticated: true,
        cancelled: false,
        error: None,
      },
      Ok(UserConsentVerificationResult::Canceled) => AuthOutcome {
        authenticated: false,
        cancelled: true,
        error: None,
      },
      Ok(_) => AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some("Authentication failed.".to_string()),
      },
      Err(error) => AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some(error.to_string()),
      },
    }
  }
}

#[cfg(target_os = "linux")]
mod platform {
  use super::AuthOutcome;

  pub(super) fn can_authenticate_user() -> bool {
    false
  }

  pub(super) fn authenticate_user(_reason: &str) -> AuthOutcome {
    AuthOutcome {
      authenticated: false,
      cancelled: false,
      error: Some("System authentication is not available on this platform.".to_string()),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn normalizes_reason_strings() {
    assert_eq!(normalize_reason("Unlock folders"), "Unlock folders");
    assert_eq!(normalize_reason("  Unlock folders  "), "Unlock folders");
    assert_eq!(normalize_reason(""), DEFAULT_REASON);
    assert_eq!(normalize_reason("   \n\t "), DEFAULT_REASON);
    assert_eq!(normalize_reason("Prism\0Auth"), "PrismAuth");
  }

  #[cfg(target_os = "macos")]
  #[test]
  fn maps_macos_cancel_and_failure_codes() {
    assert_eq!(
      platform::map_error(-2, "Canceled by user.".to_string()),
      AuthOutcome {
        authenticated: false,
        cancelled: true,
        error: None,
      }
    );
    assert_eq!(
      platform::map_error(-4, "Canceled by system.".to_string()),
      AuthOutcome {
        authenticated: false,
        cancelled: true,
        error: None,
      }
    );
    assert_eq!(
      platform::map_error(-1, "Authentication failed.".to_string()),
      AuthOutcome {
        authenticated: false,
        cancelled: false,
        error: Some("Authentication failed.".to_string()),
      }
    );
  }
}
