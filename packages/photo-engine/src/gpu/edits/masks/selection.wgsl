// How strongly a mask group selects a pixel, as `selection.rs` combines its shapes.

// The kinds of shapes, and the ways they combine, as `settings.rs` numbers them.
const LINEAR = 0u;
const RADIAL = 1u;
const BRUSH = 2u;
const LUMINANCE_RANGE = 3u;
const COLOR_RANGE = 4u;
const ADD = 0u;
const SUBTRACT = 1u;
const INTERSECT = 2u;

// What a shape selects by itself.
fn shape_strength(shape: Shape, pixel: vec2u, light: vec3f) -> f32 {
  switch shape.kind {
    case LINEAR: {
      return linear_gradient_strength(shape.linear, pixel);
    }
    case RADIAL: {
      return radial_gradient_strength(shape.radial, pixel);
    }
    case BRUSH: {
      return brush_strength(shape.first_tile, pixel);
    }
    case LUMINANCE_RANGE: {
      return luminance_range_strength(shape.luminance, light);
    }
    case COLOR_RANGE: {
      return color_range_strength(shape.color, light);
    }
    default: {
      return 0.0;
    }
  }
}

fn combine(op: u32, selected: f32, strength: f32) -> f32 {
  switch op {
    case ADD: {
      return selected + strength - selected * strength;
    }
    case SUBTRACT: {
      return selected * (1.0 - strength);
    }
    case INTERSECT, default: {
      return selected * strength;
    }
  }
}

fn invert_if(is_inverted: u32, strength: f32) -> f32 {
  return select(strength, 1.0 - strength, is_inverted != 0u);
}

fn selected_strength(pixel: vec2u, light: vec3f) -> f32 {
  var selected = 0.0;
  for (var index = 0u; index < mask_group.shape_count; index++) {
    let shape = shapes[mask_group.first_shape + index];
    let strength = shape_strength(shape, pixel, light);
    // "Not a number", which settings too large to calculate with can give, isn't over 0 either.
    let in_range = select(0.0, min(strength, 1.0), strength > 0.0);
    selected = combine(shape.op, selected, invert_if(shape.is_inverted, in_range));
  }
  return invert_if(mask_group.is_inverted, selected);
}
