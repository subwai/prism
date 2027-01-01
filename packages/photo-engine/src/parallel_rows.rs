//! Works on many rows at once, each on a thread of its own, as a photo's rows don't depend on each
//! other. All renders share one small group of threads.

use rayon::prelude::*;
use rayon::{ThreadPool, ThreadPoolBuilder};
use std::sync::LazyLock;

/// The most threads. More hardly help, as they wait for the same memory.
const MOST_THREADS: usize = 6;
/// Processor cores left to the app's window and to reading files, where there are enough.
const CORES_LEFT_FREE: usize = 2;
/// Sets the number of threads instead, to compare timings.
const THREADS_VARIABLE: &str = "PRISM_ENGINE_THREADS";

/// With fewer values than this, such as the pixels of a 360 × 360 image, the work is done before
/// the threads would have woken up.
const LEAST_VALUES: usize = 131_072;

static THREADS: LazyLock<ThreadPool> = LazyLock::new(|| {
  ThreadPoolBuilder::new()
    .num_threads(count_threads())
    .thread_name(|index| format!("photo-engine-{index}"))
    .build()
    .expect("the system can start threads")
});

fn count_threads() -> usize {
  let asked_for = std::env::var(THREADS_VARIABLE)
    .ok()
    .and_then(|count| count.parse().ok())
    .filter(|count| *count > 0);
  asked_for.unwrap_or_else(|| {
    let cores = std::thread::available_parallelism().map_or(1, usize::from);
    cores.saturating_sub(CORES_LEFT_FREE).clamp(1, MOST_THREADS)
  })
}

/// Runs `work` on the shared threads. Whatever it does with `rayon` then uses these, rather than the
/// one thread per core `rayon` would start by itself.
pub fn run_on_threads<Output: Send>(work: impl FnOnce() -> Output + Send) -> Output {
  THREADS.install(work)
}

/// Calls `work` with each row of `values`, which are `row_length` long, and the row's `y`.
///
/// `work` also gets room to work in, made by `make_room`. A thread keeps it for many rows, so they
/// needn't allocate memory. It holds whatever the row before left there.
pub fn for_each_row<Value: Send, Room>(
  values: &mut [Value],
  row_length: usize,
  make_room: impl Fn() -> Room + Send + Sync,
  work: impl Fn(&mut Room, usize, &mut [Value]) + Send + Sync,
) {
  if values.len() < LEAST_VALUES {
    let mut room = make_room();
    for (y, row) in values.chunks_exact_mut(row_length).enumerate() {
      work(&mut room, y, row);
    }
    return;
  }
  run_on_threads(|| {
    values
      .par_chunks_exact_mut(row_length)
      .enumerate()
      .for_each_init(make_room, |room, (y, row)| work(room, y, row));
  });
}

/// Calls `work` with each number from 0 to `count`, several at once, for work that doesn't come in rows.
pub fn run_numbered_tasks(count: u32, work: impl Fn(u32) + Send + Sync) {
  run_on_threads(|| (0..count).into_par_iter().for_each(work));
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The number of each row's place, written by a thread that says whether it is a shared one.
  fn number_rows(row_count: usize, row_length: usize) -> (Vec<usize>, bool) {
    let mut values = vec![(0, false); row_count * row_length];
    for_each_row(
      &mut values,
      row_length,
      || 0,
      |rows_before, y, row| {
        *rows_before += 1;
        row.fill((y, rayon::current_thread_index().is_some()));
      },
    );
    let on_shared_threads = values.iter().all(|(_, is_shared)| *is_shared);
    (values.iter().map(|(y, _)| *y).collect(), on_shared_threads)
  }

  #[test]
  fn gives_every_row_its_place() {
    for (row_count, row_length) in [(5, 3), (700, 400)] {
      let expected: Vec<usize> = (0..row_count)
        .flat_map(|y| std::iter::repeat_n(y, row_length))
        .collect();
      assert_eq!(number_rows(row_count, row_length).0, expected);
    }
  }

  #[test]
  fn uses_threads_only_for_many_values() {
    assert!(!number_rows(100, 100).1);
    assert!(number_rows(LEAST_VALUES / 256, 256).1);
  }
}
