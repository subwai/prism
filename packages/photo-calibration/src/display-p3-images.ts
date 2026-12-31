import type { Pixels } from '#metrics/score-pixels';
import sharp from 'sharp';

/** Width and height in pixels. */
export interface Size {
  width: number;
  height: number;
}

/** Lightroom's export, ready to compare. */
interface Reference {
  /** The encoded image, in Display P3. */
  image: Buffer;
  size: Size;
  /** Whether the export was in another color space, and had to be converted. */
  isConverted: boolean;
}

const PROFILE_NAME = 'Display P3';

/** Whether a color profile is Display P3's, by its name, which is text of one or two bytes a letter. */
function isDisplayP3(profile: Buffer): boolean {
  const twoByteName = Buffer.from(PROFILE_NAME, 'utf16le').swap16();
  return profile.includes(PROFILE_NAME, 0, 'latin1') || profile.includes(twoByteName);
}

/**
 * Converts an image to Display P3 by its color profile, or from sRGB if it has none. Going through
 * XYZ, which holds every color, stops Sharp cutting the colors down to sRGB on the way.
 */
function convertToDisplayP3(image: Buffer): Promise<Buffer> {
  return sharp(image)
    .pipelineColourspace('xyz')
    .withIccProfile('p3')
    .png({ compressionLevel: 1 })
    .toBuffer();
}

/** Prepares Lightroom's export. One in Display P3 is used as it is, so that converting changes nothing. */
export async function prepareReference(exported: Buffer): Promise<Reference> {
  const { height, icc, width } = await sharp(exported).metadata();
  const isConverted = !icc || !isDisplayP3(icc);
  return {
    image: isConverted ? await convertToDisplayP3(exported) : exported,
    isConverted,
    size: { height, width },
  };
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
