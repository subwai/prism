// The light of the scene in a photo, with its white balance changed, as `scene_light.rs` and
// `white_balance.rs` work it out. The tone step starts from it, and measures the photo's areas in it.

override NEARLY_BLOWN_OUT: f32;

fn change_white_balance(color: vec3f) -> vec3f {
  let corrected = max(transform_color(settings.white_balance.correction, color), vec3f(0.0));
  if settings.white_balance.spares_blown_out == 0u {
    return corrected;
  }
  let darkest = min(min(color.r, color.g), color.b);
  let blown_out = clamp((darkest - NEARLY_BLOWN_OUT) / (1.0 - NEARLY_BLOWN_OUT), 0.0, 1.0);
  return corrected + (color - corrected) * blown_out;
}

fn balanced_scene_light(photo_color: vec3f) -> vec3f {
  var color = photo_color;
  if settings.restores_scene_light != 0u {
    color = apply_keeping_hue(settings.restore_curve, color);
  }
  if settings.white_balance.is_used != 0u {
    color = change_white_balance(color);
  }
  return color;
}
