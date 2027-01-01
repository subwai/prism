//! Reads and writes JPEGs with libjpeg, in the faster version of it Mozilla maintains, MozJPEG.
//!
//! These are the only modules that call libjpeg themselves; LibRaw also calls it, for DNGs.

mod decode_jpeg;
mod encode_jpeg;
mod libjpeg_errors;

pub use decode_jpeg::{StoredPhoto, decode_smaller_jpeg};
pub use encode_jpeg::encode_jpeg;
