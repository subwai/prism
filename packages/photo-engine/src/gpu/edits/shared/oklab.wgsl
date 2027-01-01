// Colors by how they look, as `oklab.rs` converts them, and the changes of `color_changes.rs`.

override STRONGEST_CHROMA: f32;
override MOST_DARKENING: f32;
override MOST_BRIGHTENING: f32;

struct Oklab {
  lightness: f32,
  // `a` and `b`, which place the color on a wheel around grey.
  ab: vec2f,
}

fn cube_root(values: vec3f) -> vec3f {
  return sign(values) * pow(abs(values), vec3f(1.0 / 3.0));
}

fn to_oklab(light: vec3f) -> Oklab {
  let cone_roots = cube_root(transform_color(settings.oklab.light_to_cones, light));
  let color = transform_color(settings.oklab.cone_roots_to_oklab, cone_roots);
  return Oklab(color.x, color.yz);
}

fn to_light(color: Oklab) -> vec3f {
  let roots = transform_color(
    settings.oklab.oklab_to_cone_roots,
    vec3f(color.lightness, color.ab),
  );
  let light = transform_color(settings.oklab.cones_to_light, roots * roots * roots);
  return max(light, vec3f(0.0));
}

fn change_strength(color: Oklab, amount: f32) -> Oklab {
  var gain = 1.0 + amount;
  if amount > 0.0 {
    let strength = min(length(color.ab) / STRONGEST_CHROMA, 1.0);
    gain /= 1.0 + amount * strength;
  }
  return Oklab(color.lightness, color.ab * gain);
}

fn change_brightness(color: Oklab, amount: f32) -> Oklab {
  var gain = 1.0 + amount * MOST_DARKENING;
  if amount > 0.0 {
    gain = 1.0 + amount * MOST_BRIGHTENING * max(1.0 - color.lightness, 0.0);
  }
  return Oklab(color.lightness * gain, color.ab * gain);
}
