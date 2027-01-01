// Applies the sliders of a mask group to the photo as far as each pixel is selected, as `masks.rs` does.

override MIXING_FLOOR: f32;

// Mixes two colors by `amount`, from 0 to 1, in stops rather than in light.
fn mix_in_stops(light: vec3f, changed: vec3f, amount: f32) -> vec3f {
  let stops = log2((changed + MIXING_FLOOR) / (light + MIXING_FLOOR));
  return max((light + MIXING_FLOOR) * exp2(stops * amount) - MIXING_FLOOR, vec3f(0.0));
}

@compute @workgroup_size(GROUP_SIZE)
fn apply_mask_group(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  if number >= settings.photo.width * settings.photo.height {
    return;
  }
  let pixel = vec2u(number % settings.photo.width, number / settings.photo.width);
  let light = adjusted[number].rgb;
  let selected = selected_strength(pixel, light);
  if selected == 0.0 {
    return;
  }
  adjusted[number] = vec4f(mix_in_stops(light, change_locally(pixel, light), selected), 0.0);
}
