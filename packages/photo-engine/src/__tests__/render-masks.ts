import { type Color, readColor } from './expect-color';
import { GREY, photoOf } from './render-colors';
import {
  type MaskGroup,
  type MaskShape,
  renderPhoto,
  type RenderPhotoOptions,
} from '@prism/photo-engine';

// Twice as wide as tall, so a shape that mixes up the two directions shows.
export const WIDTH = 96;
const HEIGHT = 48;

/** How bright a middle grey is once its scene gets one stop more light. */
export const ONE_STOP_UP = 171;
/** How bright it is with half a stop more. */
export const HALF_A_STOP_UP = 144;
/** How bright it is as it was. */
export const [GREY_LEVEL] = GREY;

/** A shape that adds what is inside it, unless `combination` says otherwise. */
export const ADDED = { inverted: false, op: 'add' } as const;
/** The left half, with a sharp edge. */
export const LEFT_HALF = {
  ...ADDED,
  fullX: 0.499,
  fullY: 0,
  kind: 'linear',
  zeroX: 0.501,
  zeroY: 0,
} as const;
/** The upper half, with a sharp edge. */
export const TOP_HALF = {
  ...ADDED,
  fullX: 0,
  fullY: 0.499,
  kind: 'linear',
  zeroX: 0,
  zeroY: 0.501,
} as const;
/** Every pixel. */
export const EVERYWHERE = {
  ...ADDED,
  falloffHigh: 0,
  falloffLow: 0,
  kind: 'luminance-range',
  max: 1,
  min: 0,
} as const;

/** A mask group that brightens `shapes` by a stop, unless told otherwise. */
export function maskGroup(
  shapes: MaskShape[],
  { adjustments = { exposure: 1 }, ...settings }: Partial<MaskGroup> = {},
): MaskGroup {
  return { adjustments, amount: 1, enabled: true, inverted: false, shapes, ...settings };
}

/** Renders a photo whose every row holds `row`, and gives a way to look at its pixels. */
export async function renderMasks(
  row: Color[],
  masks: MaskGroup[],
  options?: Partial<RenderPhotoOptions>,
) {
  const photo = await photoOf(row, HEIGHT);
  const { data } = await renderPhoto(photo, {
    ...options,
    masks,
    quality: 100,
    type: 'image/jpeg',
  });
  return (column: number, line: number) => readColor(data, column, line);
}

/** How bright `masks` make a middle grey photo, at places given as fractions of its size. */
export async function brightnessAt(masks: MaskGroup[], places: [across: number, down: number][]) {
  const row = Array.from({ length: WIDTH }, () => GREY);
  const colorAt = await renderMasks(row, masks);
  return Promise.all(
    places.map(async ([across, down]) => {
      const [, green] = await colorAt(Math.floor(across * WIDTH), Math.floor(down * HEIGHT));
      return green;
    }),
  );
}

/**
 * How far places are selected by masks that brighten by a stop: 1 if fully, 0 if not at all, and 0.5
 * for anything between.
 */
export async function selectedAt(masks: MaskGroup[], places: [across: number, down: number][]) {
  const levels = await brightnessAt(masks, places);
  return levels.map((level) => {
    if (level <= GREY_LEVEL + 2) {
      return 0;
    }
    return level >= ONE_STOP_UP - 2 ? 1 : 0.5;
  });
}
