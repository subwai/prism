import type { Pixels } from './metrics/score-pixels';
import sharp from 'sharp';

/** Width and height in pixels. */
export interface Size {
  width: number;
  height: number;
}

const PROFILE_NAME = 'Display P3';

/** Whether a color profile is Display P3's, by its name, which is text of one or two bytes a letter. */
function isDisplayP3(profile: Buffer): boolean {
  const twoByteName = Buffer.from(PROFILE_NAME, 'utf16le').swap16();
  return profile.includes(PROFILE_NAME, 0, 'latin1') || profile.includes(twoByteName);
}

/** The size of an encoded image, which must be in Display P3. */
export async function readDisplayP3Size(image: Buffer): Promise<Size> {
  const { height, icc, width } = await sharp(image).metadata();
  if (!icc || !isDisplayP3(icc)) {
    throw new Error('The reference is not in Display P3. Export it again with that color space.');
  }
  return { height, width };
}

/** Shrinks or stretches an image to `size`. Keeping its profile stops Sharp converting it to sRGB. */
function resizeTo(image: Buffer, size: Size) {
  return sharp(image)
    .resize({ ...size, fit: 'fill' })
    .keepIccProfile();
}

/** The pixels of a Display P3 image at `size`. */
export async function readPixels(image: Buffer, size: Size): Promise<Pixels> {
  const { data, info } = await resizeTo(image, size)
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, height: info.height, width: info.width };
}

/** A smaller JPEG of a Display P3 image, for the report. */
export function makeReportImage(image: Buffer, size: Size): Promise<Buffer> {
  return resizeTo(image, size).jpeg({ quality: 90 }).toBuffer();
}
