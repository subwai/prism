// Looks light up in a curve kept as a table, as `curve_table.rs` does.

// Steps in each table.
override CURVE_STEPS: u32;

// Less light than any photo holds, to divide by instead of 0.
const TINIEST_LIGHT = 1e-30;

fn curve_output(curve: CurvePlace, light: f32) -> f32 {
  let place = sqrt(clamp(light / curve.brightest, 0.0, 1.0)) * f32(CURVE_STEPS);
  let step = min(u32(place), CURVE_STEPS - 1u);
  let below = tables[curve.first + step];
  let above = tables[curve.first + step + 1u];
  return below + (above - below) * (place - f32(step));
}

// Moves the strongest and the weakest channel, and keeps the middle one's place between them.
fn apply_keeping_hue(curve: CurvePlace, color: vec3f) -> vec3f {
  let weakest = min(min(color.r, color.g), color.b);
  let strongest = max(max(color.r, color.g), color.b);
  let new_weakest = curve_output(curve, weakest);
  let new_strongest = curve_output(curve, strongest);
  let scale = (new_strongest - new_weakest) / max(strongest - weakest, TINIEST_LIGHT);
  return new_weakest + (color - weakest) * scale;
}
