//! A small calculation that shows a graphics card does what a render needs: take numbers, change them
//! and give them back.

use super::program::{Program, SourceFile};
use super::read_back::run_and_read_back;
use super::renderer::GpuRenderer;
use wgpu::util::{BufferInitDescriptor, DeviceExt};
use wgpu::{BufferUsages, CommandEncoderDescriptor};

const PROGRAM: SourceFile = SourceFile {
  text: include_str!("smoke_check.wgsl"),
  constants: &[],
};
/// How many numbers to change.
const COUNT: u32 = 256;

/// Fails if the card can't calculate, or gets it wrong.
pub fn check_compute(renderer: &GpuRenderer) -> Result<(), String> {
  let results = change_numbers(renderer, 0..COUNT)?;
  if results
    .into_iter()
    .eq((0..COUNT).map(|number| number * 3 + 1))
  {
    Ok(())
  } else {
    Err("The graphics card calculates wrong.".into())
  }
}

/// Has the card multiply each of `numbers` by three and add one.
fn change_numbers(
  renderer: &GpuRenderer,
  numbers: impl Iterator<Item = u32>,
) -> Result<Vec<u32>, String> {
  let _turn = renderer.wait_for_turn();
  let device = &renderer.device;
  let program = Program::compile(device, "change_numbers", &[PROGRAM]);
  let numbers: Vec<u32> = numbers.collect();
  let buffer = device.create_buffer_init(&BufferInitDescriptor {
    label: Some("smoke check"),
    contents: bytemuck::cast_slice(&numbers),
    usage: BufferUsages::STORAGE | BufferUsages::COPY_SRC,
  });
  let mut commands = device.create_command_encoder(&CommandEncoderDescriptor::default());
  program.run(device, &mut commands, &[(0, &buffer)], COUNT);
  let results = run_and_read_back(renderer, commands, &buffer)?;
  let (numbers, _) = results.as_chunks();
  Ok(numbers.iter().copied().map(u32::from_le_bytes).collect())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_card_calculates_right() {
    // Not the shared card: that one runs this check itself, so a failure would look like no card.
    let Ok(renderer) = GpuRenderer::connect() else {
      return eprintln!("Skipped: this computer has no graphics card.");
    };
    assert_eq!(check_compute(&renderer), Ok(()));
  }
}
