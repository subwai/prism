//! A program for the graphics card: compiling it, and running it on buffers.

use wgpu::{
  BindGroupDescriptor, BindGroupEntry, Buffer, CommandEncoder, ComputePassDescriptor,
  ComputePipeline, ComputePipelineDescriptor, Device, PipelineCompilationOptions,
  ShaderModuleDescriptor, ShaderSource,
};

/// Numbers the items of a program. Every program starts with it.
const ITEM_NUMBER: &str = include_str!("item_number.wgsl");
/// How many items a program works on in one group, as `item_number.wgsl` says.
const GROUP_SIZE: u32 = 64;
/// How many groups to start in one row. The card takes at most 65,535.
const MOST_GROUPS_IN_ROW: u32 = 1024;

/// One of the files a program is made of. WGSL has no way to include one in another, so they are joined.
#[derive(Clone, Copy)]
pub struct SourceFile {
  pub text: &'static str,
  /// The value of each constant the file declares with `override`, by its name there.
  pub constants: &'static [(&'static str, f64)],
}

/// A compiled program, ready to run.
pub struct Program {
  pipeline: ComputePipeline,
}

impl Program {
  /// Compiles the program that begins with the function `start` in `files`. The renderer hears of a
  /// mistake in it, as it does of every failure.
  pub fn compile(device: &Device, start: &str, files: &[SourceFile]) -> Self {
    let label = Some(start);
    let text: String = files.iter().map(|file| file.text).collect();
    let constants: Vec<_> = files
      .iter()
      .flat_map(|file| file.constants.iter().copied())
      .collect();
    let module = device.create_shader_module(ShaderModuleDescriptor {
      label,
      source: ShaderSource::Wgsl([ITEM_NUMBER, &text].concat().into()),
    });
    let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
      label,
      // Worked out from the buffers the program uses.
      layout: None,
      module: &module,
      entry_point: Some(start),
      compilation_options: PipelineCompilationOptions {
        constants: &constants,
        ..PipelineCompilationOptions::default()
      },
      cache: None,
    });
    Self { pipeline }
  }

  /// Adds a run of the program to `commands`, for `item_count` items. Each buffer comes with its
  /// `@binding` number in the program.
  pub fn run(
    &self,
    device: &Device,
    commands: &mut CommandEncoder,
    buffers: &[(u32, &Buffer)],
    item_count: u32,
  ) {
    let entries: Vec<BindGroupEntry> = buffers
      .iter()
      .map(|(binding, buffer)| BindGroupEntry {
        binding: *binding,
        resource: buffer.as_entire_binding(),
      })
      .collect();
    let bind_group = device.create_bind_group(&BindGroupDescriptor {
      label: None,
      layout: &self.pipeline.get_bind_group_layout(0),
      entries: &entries,
    });
    let group_count = item_count.div_ceil(GROUP_SIZE);
    let groups_in_row = group_count.min(MOST_GROUPS_IN_ROW);
    let mut pass = commands.begin_compute_pass(&ComputePassDescriptor::default());
    pass.set_pipeline(&self.pipeline);
    pass.set_bind_group(0, &bind_group, &[]);
    // The last row can have groups past the last item, which a program skips.
    pass.dispatch_workgroups(groups_in_row, group_count.div_ceil(groups_in_row), 1);
  }
}
