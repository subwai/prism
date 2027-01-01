//! A semaphore: lets a fixed number of threads do something at once, and has the others wait.

use std::sync::{Condvar, Mutex, PoisonError};

pub struct Semaphore {
  /// How many more threads may go ahead.
  free: Mutex<usize>,
  /// Wakes a waiting thread when one is done.
  released: Condvar,
}

/// Leave to go ahead, until it is dropped.
#[must_use = "dropping it lets another thread go ahead"]
pub struct Permit<'a> {
  semaphore: &'a Semaphore,
}

impl Semaphore {
  pub fn new(most_at_once: usize) -> Self {
    Self {
      free: Mutex::new(most_at_once),
      released: Condvar::new(),
    }
  }

  /// Waits until this thread may go ahead.
  pub fn acquire(&self) -> Permit<'_> {
    // A thread that panicked while holding the lock left a correct count, so the lock stays usable.
    let free = self.free.lock().unwrap_or_else(PoisonError::into_inner);
    let mut free = self
      .released
      .wait_while(free, |free| *free == 0)
      .unwrap_or_else(PoisonError::into_inner);
    *free -= 1;
    Permit { semaphore: self }
  }
}

impl Drop for Permit<'_> {
  fn drop(&mut self) {
    let semaphore = self.semaphore;
    *semaphore
      .free
      .lock()
      .unwrap_or_else(PoisonError::into_inner) += 1;
    semaphore.released.notify_one();
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicUsize, Ordering};
  use std::thread;

  #[test]
  fn lets_only_so_many_threads_go_ahead_at_once() {
    let semaphore = Semaphore::new(2);
    let working = AtomicUsize::new(0);
    let most_working = AtomicUsize::new(0);
    thread::scope(|scope| {
      for _ in 0..8 {
        scope.spawn(|| {
          for _ in 0..100 {
            let _permit = semaphore.acquire();
            let now = working.fetch_add(1, Ordering::SeqCst) + 1;
            most_working.fetch_max(now, Ordering::SeqCst);
            thread::yield_now();
            working.fetch_sub(1, Ordering::SeqCst);
          }
        });
      }
    });
    assert!(most_working.into_inner() <= 2);
    assert_eq!(semaphore.free.into_inner().unwrap(), 2);
  }

  #[test]
  fn gives_the_permit_back_when_its_thread_panics() {
    let semaphore = Semaphore::new(1);
    let panicked = thread::scope(|scope| {
      scope
        .spawn(|| {
          let _permit = semaphore.acquire();
          panic!("The work failed, as this test wants.");
        })
        .join()
    });
    assert!(panicked.is_err());
    drop(semaphore.acquire());
  }
}
