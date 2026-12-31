import type { SharpOptions } from 'sharp';

/**
 * How photos are decoded: those over 100 megapixels are refused, and a damaged one shows what
 * can be read of it, as Chromium shows a JPEG cut short. Sharp's default fails on any warning,
 * and libvips warns of a truncated JPEG, so such a photo had no thumbnail at all.
 */
export const DECODING: SharpOptions = { failOn: 'none', limitInputPixels: 100_000_000 };
