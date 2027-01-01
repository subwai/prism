//! Puts all the tables of a render after each other in one buffer, as a program can use only a few.

use super::shrinking::lanczos_weights::LanczosWeights;
use crate::curve_table::CurveTable;
use bytemuck::{Pod, Zeroable};

/// The tables so far.
#[derive(Default)]
pub struct Tables {
  values: Vec<f32>,
}

/// Where a curve is among the tables.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct CurvePlace {
  /// 0 for a curve that changes nothing. The rest is then empty.
  pub is_used: u32,
  /// Where its first output is.
  first: u32,
  /// The brightest light it holds an output for.
  brightest: f32,
  unused: u32,
}

/// Where the weights to shrink one edge of an image are among the tables.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct WeightsPlace {
  /// How many pixels count for each one of the smaller image.
  per_pixel: u32,
  /// Where the table of the first pixel that counts for each is.
  first_start: u32,
  /// Where the weights are: `per_pixel` for each.
  first_weight: u32,
  unused: u32,
}

impl Tables {
  /// Adds a table, and says where its first value is.
  pub fn add(&mut self, table: impl IntoIterator<Item = f32>) -> u32 {
    let first = self.values.len() as u32;
    self.values.extend(table);
    first
  }

  pub fn add_curve(&mut self, curve: &CurveTable) -> CurvePlace {
    CurvePlace {
      is_used: 1,
      first: self.add(curve.outputs.iter().copied()),
      brightest: curve.brightest,
      unused: 0,
    }
  }

  pub fn add_weights(&mut self, weights: &LanczosWeights) -> WeightsPlace {
    WeightsPlace {
      per_pixel: weights.per_pixel,
      // These fit in a float exactly: no edge is over 16 million pixels long.
      first_start: self.add(weights.starts.iter().map(|start| *start as f32)),
      first_weight: self.add(weights.weights.iter().copied()),
      unused: 0,
    }
  }

  /// All the tables.
  pub fn values(&self) -> &[f32] {
    &self.values
  }
}
