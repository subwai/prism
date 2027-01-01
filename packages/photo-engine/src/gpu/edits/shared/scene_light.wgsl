// The light of the scene in the photo, with its white balance changed. The tone step starts from it, and
// measures the photo's areas in it.

fn scene_light_at(pixel: u32) -> vec3f {
  var color = photo_color(pixel);
  if settings.restores_scene_light != 0u {
    color = apply_keeping_hue(settings.restore_curve, color);
  }
  if settings.white_balance.is_used != 0u {
    color = change_white_balance(settings.white_balance, color);
  }
  return color;
}
