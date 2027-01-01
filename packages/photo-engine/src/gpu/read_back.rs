//! Gets what the graphics card worked out back into the computer's memory.

use super::renderer::GpuRenderer;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;
use wgpu::{
  Buffer, BufferAsyncError, BufferDescriptor, BufferUsages, CommandEncoder, MapMode, PollType,
};

/// How long a card may take. A render takes well under a second, so one that takes this long hangs.
const LONGEST_WAIT: Duration = Duration::from_secs(10);

/// Runs `commands` on the card, waits until they are done, and returns what they left in `result`.
/// That buffer needs the `COPY_SRC` usage.
///
/// A card that fails or hangs is given up on, for the rest of the process.
pub fn run_and_read_back(
  renderer: &GpuRenderer,
  mut commands: CommandEncoder,
  result: &Buffer,
) -> Result<Vec<u8>, String> {
  // Programs can't write to a buffer the processor can read, so the card copies the result to one.
  let readable = renderer.device.create_buffer(&BufferDescriptor {
    label: Some("read back"),
    size: result.size(),
    usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
    mapped_at_creation: false,
  });
  commands.copy_buffer_to_buffer(result, 0, &readable, 0, None);
  let submission = renderer.queue.submit([commands.finish()]);

  let (sender, receiver) = mpsc::channel();
  readable.map_async(MapMode::Read, .., move |outcome| {
    // Nobody listens any more once the wait below has failed.
    let _ = sender.send(outcome);
  });
  let wait = PollType::Wait {
    submission_index: submission,
    timeout: Some(LONGEST_WAIT),
  };
  if let Err(error) = renderer.device.poll(wait) {
    renderer.give_up(format!("The graphics card didn't answer. {error}"));
  }
  renderer.check_working()?;
  read_bytes(&receiver, &readable).inspect_err(|error| renderer.give_up(error.clone()))
}

/// Copies the bytes of `readable` once `receiver` hears that the processor may read them.
fn read_bytes(
  receiver: &Receiver<Result<(), BufferAsyncError>>,
  readable: &Buffer,
) -> Result<Vec<u8>, String> {
  // Another render that waits for the card can be the one to hear that this buffer is ready, and so
  // tell us a moment later.
  receiver
    .recv_timeout(LONGEST_WAIT)
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
  let bytes = readable
    .get_mapped_range(..)
    .map_err(|error| error.to_string())?;
  Ok(bytes.to_vec())
}
