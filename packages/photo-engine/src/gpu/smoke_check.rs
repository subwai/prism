//! A small calculation that shows a graphics card does what a render needs: take numbers, change them
//! and give them back.

use super::read_back::run_and_read_back;
use super::renderer::GpuRenderer;
use wgpu::{
  BindGroupDescriptor, BindGroupEntry, BufferDescriptor, BufferUsages, CommandEncoderDescriptor,
  ComputePassDescriptor, ComputePipelineDescriptor,
};

/// How many numbers to change.
const COUNT: u32 = 256;
/// How many numbers the program changes in one group, as `smoke_check.wgsl` says.
const GROUP_SIZE: u32 = 64;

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
  let bytes: Vec<u8> = numbers.flat_map(u32::to_le_bytes).collect();
  let buffer = device.create_buffer(&BufferDescriptor {
    label: Some("smoke check"),
    size: bytes.len() as u64,
    usage: BufferUsages::STORAGE | BufferUsages::COPY_DST | BufferUsages::COPY_SRC,
    mapped_at_creation: false,
  });
  renderer.queue.write_buffer(&buffer, 0, &bytes);

  let program = device.create_shader_module(wgpu::include_wgsl!("smoke_check.wgsl"));
  let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
    label: Some("smoke check"),
    layout: None,
    module: &program,
    entry_point: None,
    compilation_options: Default::default(),
    cache: None,
  });
  let bind_group = device.create_bind_group(&BindGroupDescriptor {
    label: Some("smoke check"),
    layout: &pipeline.get_bind_group_layout(0),
    entries: &[BindGroupEntry {
      binding: 0,
      resource: buffer.as_entire_binding(),
    }],
  });

  let mut commands = device.create_command_encoder(&CommandEncoderDescriptor::default());
  {
    let mut pass = commands.begin_compute_pass(&ComputePassDescriptor::default());
    pass.set_pipeline(&pipeline);
    pass.set_bind_group(0, &bind_group, &[]);
    pass.dispatch_workgroups(COUNT.div_ceil(GROUP_SIZE), 1, 1);
  }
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
