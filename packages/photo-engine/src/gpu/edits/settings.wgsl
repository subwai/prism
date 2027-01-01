// The edits of one photo, as `settings.rs` writes them. Both must have the same fields in the same
// order. `settings.rs` says what each is.

// Three rows of a matrix for colors. The fourth number of each row is unused.
alias ColorMatrix = array<vec4f, 3>;

struct CurvePlace {
  is_used: u32,
  first: u32,
  brightest: f32,
  unused: u32,
}

struct ImagePlace {
  first: u32,
  stride: u32,
  width: u32,
  height: u32,
}

struct OklabMatrices {
  light_to_cones: ColorMatrix,
  cone_roots_to_oklab: ColorMatrix,
  oklab_to_cone_roots: ColorMatrix,
  cones_to_light: ColorMatrix,
}

struct WhiteBalance {
  correction: ColorMatrix,
  is_used: u32,
  spares_blown_out: u32,
  unused_1: u32,
  unused_2: u32,
}

struct Tone {
  curve: CurvePlace,
  exposure: f32,
  exposure_gain: f32,
  highlights: f32,
  shadows: f32,
  white_stops: f32,
  uses_areas: u32,
  unused_1: u32,
  unused_2: u32,
}

struct AreaGrid {
  cell_edge: u32,
  columns: u32,
  rows: u32,
  radius: u32,
}

struct Curves {
  all_channels: CurvePlace,
  red: CurvePlace,
  green: CurvePlace,
  blue: CurvePlace,
}

struct Color {
  changes_color: u32,
  turns_grey: u32,
  uses_mixer: u32,
  first_hue_change: u32,
  first_grey_brightness: u32,
  vibrance: f32,
  saturation: f32,
  skin_a: f32,
  skin_b: f32,
  unused_1: u32,
  unused_2: u32,
  unused_3: u32,
}

struct Frame {
  center_x: f32,
  center_y: f32,
  sin: f32,
  cos: f32,
}

struct WeightsPlace {
  per_pixel: u32,
  first_start: u32,
  first_weight: u32,
  unused: u32,
}

struct Shrinking {
  columns: WeightsPlace,
  rows: WeightsPlace,
}

struct Vignette {
  is_used: u32,
  amount: f32,
  start: f32,
  end: f32,
  highlights: f32,
  center_x: f32,
  center_y: f32,
  radius_x: f32,
  radius_y: f32,
  power: f32,
  corner: f32,
  unused: u32,
}

struct Grade {
  tint_a: f32,
  tint_b: f32,
  brightness: f32,
  unused: u32,
}

struct ColorGrading {
  shadows: Grade,
  midtones: Grade,
  highlights: Grade,
  is_used: u32,
  shadows_end: f32,
  highlights_start: f32,
  fade: f32,
}

struct Settings {
  photo: ImagePlace,
  cropped: ImagePlace,
  finished: ImagePlace,
  screen_to_working_space: ColorMatrix,
  working_space_to_display_p3: ColorMatrix,
  oklab: OklabMatrices,
  working_space_to_xyz: ColorMatrix,
  restore_curve: CurvePlace,
  finish_curve: CurvePlace,
  white_balance: WhiteBalance,
  tone: Tone,
  areas: AreaGrid,
  curves: Curves,
  color: Color,
  frame: Frame,
  shrinking: Shrinking,
  vignette: Vignette,
  color_grading: ColorGrading,
  restores_scene_light: u32,
  first_screen_light: u32,
  is_stored: u32,
  color_step: u32,
}

@group(0) @binding(0) var<uniform> settings: Settings;
// All tables after each other. The settings say where each starts.
@group(0) @binding(1) var<storage, read> tables: array<f32>;

fn transform_color(matrix: ColorMatrix, color: vec3f) -> vec3f {
  return vec3f(
    dot(matrix[0].xyz, color),
    dot(matrix[1].xyz, color),
    dot(matrix[2].xyz, color),
  );
}
