// What to shrink, and to which size. `shrinking.rs` writes this, and says what each field is.

struct Shrinking {
  image: ImagePlace,
  to: ImagePlace,
  columns: WeightsPlace,
  rows: WeightsPlace,
}

struct WeightsPlace {
  per_pixel: u32,
  first_start: u32,
  first_weight: u32,
  unused: u32,
}

@group(0) @binding(7) var<uniform> shrinking: Shrinking;
