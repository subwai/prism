import { makeReportImage, prepareReference, readPixels, type Size } from '#display-p3-images';
import type { CalibrationCase } from '#find-cases';
import { type PixelScores, scorePixels } from '#metrics/score-pixels';
import { readAdjustments } from '#read-adjustments';
import { drawHeatmap } from '#report/heatmap';
import { type RenderAcceleration, renderPhoto, type RenderPhotoOptions } from '@prism/photo-engine';
import type { PhotoAdjustments } from '@prism/xmp-adjustments';
import { readFile } from 'node:fs/promises';

/** A photo compared with Lightroom's export of it. */
export interface ScoredCase {
  kind: 'scored';
  name: string;
  /** The Lightroom edits it was rendered with. */
  adjustments: PhotoAdjustments;
  /** Whether Lightroom's export was in another color space than Display P3. */
  isReferenceConverted: boolean;
  /** How many pixels wider and taller Prism's image is than Lightroom's, at full size. */
  sizeDifference: Size;
  scores: PixelScores;
  /** The images for the report, encoded. */
  images: {
    /** The photo without its edits: a JPEG. */
    original: Buffer;
    /** Lightroom's export: a JPEG. */
    reference: Buffer;
    /** What Prism made of the photo and its edits: a JPEG. */
    rendered: Buffer;
    /** Where the two differ: a PNG. */
    heatmap: Buffer;
  };
}

/** A photo that couldn't be compared, such as one the engine can't read. */
interface FailedCase {
  kind: 'failed';
  name: string;
  /** What went wrong, for a person to read. */
  reason: string;
}

export type CaseResult = ScoredCase | FailedCase;

/**
 * The longest edge the images are compared at. Shrinking them evens out noise and sharpening, which
 * Lightroom treats in its own way, so the scores show how close the colors and tones are.
 */
const COMPARED_EDGE = 1000;

/** The best quality, so that JPEG's own losses don't count as differences. */
const BEST_JPEG = { quality: 100, type: 'image/jpeg' } as const;

/** `size` shrunk to the size the images are compared at. */
function comparedSize({ height, width }: Size): Size {
  const scale = Math.min(1, COMPARED_EDGE / Math.max(height, width));
  return {
    height: Math.max(1, Math.round(height * scale)),
    width: Math.max(1, Math.round(width * scale)),
  };
}

/**
 * Renders a photo with its Lightroom edits, and compares it with Lightroom's own export. `acceleration`
 * says what runs the edits.
 */
export async function scoreCase(
  photo: CalibrationCase,
  acceleration: RenderAcceleration,
): Promise<CaseResult> {
  try {
    return await compareWithReference(photo, acceleration);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { kind: 'failed', name: photo.name, reason };
  }
}

async function compareWithReference(
  photo: CalibrationCase,
  acceleration: RenderAcceleration,
): Promise<ScoredCase> {
  const reference = await prepareReference(await readFile(photo.reference));
  const original = await readFile(photo.original);
  const adjustments = await readAdjustments(photo, original);

  // Every edit is handed over, and the engine skips those it has no setting for yet. So a new step
  // in the engine is scored without a change here.
  const options: RenderPhotoOptions = { ...adjustments, ...BEST_JPEG, acceleration };
  const rendered = await renderPhoto(original, options);
  const unedited = await renderPhoto(original, {
    ...BEST_JPEG,
    halfSize: true,
    maxEdge: COMPARED_EDGE,
    quality: 90,
  });

  const size = comparedSize(reference.size);
  const scores = scorePixels(
    await readPixels(reference.image, size),
    await readPixels(rendered.data, size),
  );
  return {
    adjustments,
    images: {
      heatmap: await drawHeatmap(scores.colorDifference.perPixel, size),
      original: unedited.data,
      reference: await makeReportImage(reference.image, size),
      rendered: await makeReportImage(rendered.data, comparedSize(rendered)),
    },
    isReferenceConverted: reference.isConverted,
    kind: 'scored',
    name: photo.name,
    scores,
    sizeDifference: {
      height: rendered.height - reference.size.height,
      width: rendered.width - reference.size.width,
    },
  };
}
