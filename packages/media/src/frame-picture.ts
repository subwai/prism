import { DECODING } from '#thumbnails/generate-thumbnail';
import sharp from 'sharp';

/** The size of a 4K TV's screen, which it shows a picture of without scaling it. */
export const FRAME_WIDTH = 3840;
export const FRAME_HEIGHT = 2160;
/**
 * How much of a photo may be cut off to fill the screen. Photos from cameras (3:2) lose 16% and
 * from phones (4:3) 25%, held sideways; portraits and panoramas would lose far more.
 */
const MOST_CUT_OFF = 0.26;
/** The mat around a photo that doesn't fill the screen: a warm white, as around a print. */
const MAT_COLOR = '#ece8e1';
/** The mat's width at the nearest edges of the screen. */
const MAT_MARGIN = 120;
const JPEG_QUALITY = 90;

/** Whether a photo of this shape fills the screen without losing more than `MOST_CUT_OFF`. */
export function fillsFrame({ width, height }: { width: number; height: number }): boolean {
  const photoShape = width / height;
  const screenShape = FRAME_WIDTH / FRAME_HEIGHT;
  const kept = Math.min(photoShape, screenShape) / Math.max(photoShape, screenShape);
  return 1 - kept <= MOST_CUT_OFF;
}

/**
 * A photo as a TV that hangs as a picture frame shows it: a JPEG the size of its screen, filled
 * when the photo is near its shape, or else with the whole photo on a mat. It is in sRGB, as such
 * TVs take a picture's numbers for sRGB, and one in a wider colour space looks washed out.
 */
export async function generateFramePicture(photo: Uint8Array): Promise<Uint8Array> {
  const { autoOrient } = await sharp(photo, DECODING).metadata();
  const upright = sharp(photo, DECODING).autoOrient();
  const fitted = fillsFrame(autoOrient)
    ? upright.resize({ fit: 'cover', height: FRAME_HEIGHT, width: FRAME_WIDTH })
    : upright
        .resize({
          background: MAT_COLOR,
          fit: 'contain',
          height: FRAME_HEIGHT - 2 * MAT_MARGIN,
          width: FRAME_WIDTH - 2 * MAT_MARGIN,
        })
        .extend({
          background: MAT_COLOR,
          bottom: MAT_MARGIN,
          left: MAT_MARGIN,
          right: MAT_MARGIN,
          top: MAT_MARGIN,
        });
  return fitted
    .flatten({ background: MAT_COLOR })
    .withIccProfile('srgb')
    .jpeg({ quality: JPEG_QUALITY })
    .toBuffer();
}
