// CIE Lab, the colors that color ranges are measured in, as `cie_lab.rs` converts them.

override LINE_END: f32;
override LINE_SLOPE: f32;
override LINE_START: f32;

// The least and the most of each part of Lab in the photo.
struct ColorExtent {
  least: vec3f,
  most: vec3f,
}

// Puts light on a scale where equal steps look about equally large.
fn even_steps(light: vec3f) -> vec3f {
  let roots = pow(max(light, vec3f(LINE_END)), vec3f(1.0 / 3.0));
  return select(LINE_SLOPE * light + LINE_START, roots, light > vec3f(LINE_END));
}

fn to_lab(light: vec3f) -> vec3f {
  let steps = even_steps(transform_color(settings.working_space_to_xyz, light));
  return vec3f(
    1.16 * steps.y - 0.16,
    5.0 * (steps.x - steps.y),
    2.0 * (steps.y - steps.z),
  );
}
