// The mask groups of one photo, as `settings.rs` beside this writes them. Both must have the same fields
// in the same order. `settings.rs` says what each is.

struct LinearGradient {
  first: f32,
  per_column: f32,
  per_row: f32,
  unused: u32,
}

struct RadialGradient {
  center_x: f32,
  center_y: f32,
  per_column_x: f32,
  per_column_y: f32,
  per_row_x: f32,
  per_row_y: f32,
  fade_start: f32,
  fade_end: f32,
  fade_power: f32,
  unused_1: u32,
  unused_2: u32,
  unused_3: u32,
}

struct LuminanceRange {
  fade_in_start: f32,
  min: f32,
  max: f32,
  fade_out_end: f32,
}

struct ColorRange {
  first_sample: u32,
  sample_count: u32,
  reach: f32,
  unused: u32,
}

struct Shape {
  kind: u32,
  op: u32,
  is_inverted: u32,
  first_tile: u32,
  linear: LinearGradient,
  radial: RadialGradient,
  luminance: LuminanceRange,
  color: ColorRange,
}

struct MaskGroup {
  first_shape: u32,
  shape_count: u32,
  is_inverted: u32,
  changes_scene_light: u32,
  white_balance: WhiteBalance,
  tone: Tone,
  clarity: f32,
  saturation: f32,
  unused_1: u32,
  unused_2: u32,
}

@group(0) @binding(5) var<uniform> mask_group: MaskGroup;
// The shapes of all groups, after each other.
@group(0) @binding(6) var<storage, read> shapes: array<Shape>;
