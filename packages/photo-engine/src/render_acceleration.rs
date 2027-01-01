//! Whether the graphics card may run a photo's edits.

/// What runs the edits.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum RenderAcceleration {
  /// The graphics card where there is one that can, or else the processor.
  #[default]
  Auto,
  /// The graphics card, or the render fails. For tests and measurements.
  Gpu,
  /// The processor. The graphics card isn't even looked for.
  Cpu,
}

impl RenderAcceleration {
  /// Reads the `acceleration` option.
  pub fn new(name: Option<&str>) -> Result<Self, String> {
    match name {
      None => Ok(Self::default()),
      Some("auto") => Ok(Self::Auto),
      Some("gpu") => Ok(Self::Gpu),
      Some("cpu") => Ok(Self::Cpu),
      Some(other) => Err(format!(
        "acceleration must be auto, gpu or cpu, not {other}."
      )),
    }
  }
}
