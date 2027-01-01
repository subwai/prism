// How strongly gradients select a pixel, as `linear_gradient.rs` and `radial_gradient.rs` work it out.

fn linear_gradient_strength(gradient: LinearGradient, pixel: vec2u) -> f32 {
  let row_start = gradient.first + f32(pixel.y) * gradient.per_row;
  return smoothstep(0.0, 1.0, row_start + f32(pixel.x) * gradient.per_column);
}

// How much of a radial gradient's strength is gone at a distance from its center.
fn radial_fade(gradient: RadialGradient, distance: f32) -> f32 {
  let progress = clamp(
    (distance - gradient.fade_start) / (gradient.fade_end - gradient.fade_start),
    0.0,
    1.0,
  );
  return smoothstep(0.0, 1.0, pow(progress, gradient.fade_power));
}

fn radial_gradient_strength(gradient: RadialGradient, pixel: vec2u) -> f32 {
  let from_center = vec2f(pixel) + 0.5 - vec2f(gradient.center_x, gradient.center_y);
  let turned = from_center.x * vec2f(gradient.per_column_x, gradient.per_column_y)
    + from_center.y * vec2f(gradient.per_row_x, gradient.per_row_y);
  return 1.0 - radial_fade(gradient, length(turned));
}
