import { type Color, readMiddleRow } from './expect-color';
import { renderPhoto, type RenderPhotoOptions } from '@prism/photo-engine';
import sharp from 'sharp';

/** The settings that change a photo's colors, leaving out its size, shape and encoding. */
export type Adjustments = Pick<RenderPhotoOptions, 'color' | 'curves' | 'tone' | 'whiteBalance'>;

const PATCH_WIDTH = 16;
const PHOTO_HEIGHT = 16;
/** A middle grey. */
export const GREY: Color = [118, 118, 118];

/** A PNG whose every row holds `colors`, one a pixel. */
export function photoOf(colors: Color[], height = PHOTO_HEIGHT): Promise<Buffer> {
  const row = Buffer.from(colors.flat());
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  const raw = { channels: 3, height, width: colors.length } as const;
  return sharp(pixels, { raw }).png().toBuffer();
}

/** Renders a photo whose every row holds `colors`, and gives the row it became. */
export async function renderRow(colors: Color[], adjustments: Adjustments): Promise<Color[]> {
  const { data } = await renderPhoto(await photoOf(colors), {
    ...adjustments,
    quality: 100,
    type: 'image/jpeg',
  });
  return readMiddleRow(data);
}

/** Renders a photo of wide patches side by side, and gives the color at the middle of each. */
export async function renderPatches(patches: Color[], adjustments: Adjustments): Promise<Color[]> {
  const colors = patches.flatMap((color) => Array.from({ length: PATCH_WIDTH }, () => color));
  const row = await renderRow(colors, adjustments);
  return [...patches.keys()].map(
    (patch) => row[patch * PATCH_WIDTH + PATCH_WIDTH / 2] ?? [0, 0, 0],
  );
}

/** Renders patches of grey, and gives how bright each became, from 0 to 255. */
export async function renderGreys(levels: number[], adjustments: Adjustments): Promise<number[]> {
  const patches = levels.map((level): Color => [level, level, level]);
  return (await renderPatches(patches, adjustments)).map(([, green]) => green);
}

/**
 * Which way each patch of grey moved: 1 if it got brighter, -1 darker, and 0 if it stayed. Up to 2
 * levels of 255 is not a visible change.
 */
export async function movedGreys(levels: number[], adjustments: Adjustments): Promise<number[]> {
  const rendered = await renderGreys(levels, adjustments);
  const changes = rendered.map((level, index) => level - (levels[index] ?? 0));
  return changes.map((change) => (Math.abs(change) <= 2 ? 0 : Math.sign(change)));
}
