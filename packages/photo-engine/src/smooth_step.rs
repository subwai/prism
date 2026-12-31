/// Rises smoothly from 0 at `start` to 1 at `end`, and stays level outside them.
pub fn smooth_step(start: f32, end: f32, value: f32) -> f32 {
  let t = ((value - start) / (end - start)).clamp(0.0, 1.0);
  t * t * (3.0 - 2.0 * t)
}
