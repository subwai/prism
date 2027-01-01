// Shifts a color to another light, as `white_balance.rs` does.

override NEARLY_BLOWN_OUT: f32;

fn change_white_balance(white_balance: WhiteBalance, color: vec3f) -> vec3f {
  let corrected = max(transform_color(white_balance.correction, color), vec3f(0.0));
  if white_balance.spares_blown_out == 0u {
    return corrected;
  }
  let darkest = min(min(color.r, color.g), color.b);
  let blown_out = clamp((darkest - NEARLY_BLOWN_OUT) / (1.0 - NEARLY_BLOWN_OUT), 0.0, 1.0);
  return corrected + (color - corrected) * blown_out;
}
