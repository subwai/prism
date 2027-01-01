import { DECODING } from '#decoding';
import type { ActiveAdjustments } from '#rendering/active-adjustments';
import {
  extractRawPreview,
  type RenderAcceleration,
  type RenderedPhoto,
  renderPhoto,
  type RenderPhotoOptions,
} from '@prism/photo-engine';
import { canShowEdits, isRaw } from '@prism/shared';
import type { PhotoAdjustments } from '@prism/xmp-adjustments';
import sharp from 'sharp';

// Sharp decodes most photos. Two kinds go through `@prism/photo-engine`, Prism's own renderer: RAW
// photos, which Sharp can't decode, and photos with edits, which Sharp can't apply. The engine is
// handed bytes that were already read, so it never reads the disk or share itself.

/** A photo to make an image of, already read. */
export interface PhotoToRender {
  /** Its path or name, which tells its format. */
  file: string;
  /** The whole file. */
  bytes: Uint8Array;
  /** The edits to show, or `null` or left out to show the photo as its file has it. */
  adjustments?: ActiveAdjustments | null;
}

/** The size and encoding of an image the engine makes. */
export type EngineOutput = Pick<
  RenderPhotoOptions,
  'acceleration' | 'halfSize' | 'maxEdge' | 'quality' | 'type'
>;

let renderAcceleration: RenderAcceleration = 'auto';

/** What runs the edits of the photos this process renders. */
export function getRenderAcceleration(): RenderAcceleration {
  return renderAcceleration;
}

/**
 * Sets what runs the edits of the photos this process renders from now on. Each process has a
 * setting of its own, `auto` until this is called.
 */
export function setRenderAcceleration(acceleration: RenderAcceleration): void {
  renderAcceleration = acceleration;
}

/** Whether the engine renders `photo`, because it is a RAW photo or has edits to show. */
export function needsEngine({ file, adjustments }: Omit<PhotoToRender, 'bytes'>): boolean {
  return isRaw(file) || (Boolean(adjustments) && canShowEdits(file));
}

/** `bytes` as the engine takes them, without copying them. */
function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The JPEG the camera put inside a RAW photo, or `null` if it has none or can't be read. */
function cameraPreview({ bytes }: PhotoToRender): Promise<Buffer | null> {
  return extractRawPreview(asBuffer(bytes)).catch(() => null);
}

/**
 * The camera's own JPEG of the RAW `photo`, if its longer edge has at least `leastEdge` pixels.
 * Reading it takes milliseconds, where developing the RAW data takes seconds. It is `null` for an
 * edited photo, as the camera made it before the edits, and for a photo that isn't RAW.
 */
export async function cameraPreviewAsShown(
  photo: PhotoToRender,
  leastEdge: number,
): Promise<Buffer | null> {
  if (photo.adjustments || !isRaw(photo.file)) {
    return null;
  }
  const preview = await cameraPreview(photo);
  if (!preview) {
    return null;
  }
  const { height, width } = await sharp(preview, DECODING).metadata();
  return Math.max(height, width) >= leastEdge ? preview : null;
}

/**
 * Another image of `photo` for the engine, when it can't decode the photo itself: the camera's
 * preview of a RAW photo, or what Sharp decodes of any other, such as a TIFF compressed as JPEG or
 * a JPEG cut short. `null` if there is none.
 */
function decodableCopy(photo: PhotoToRender): Promise<Buffer | null> {
  if (isRaw(photo.file)) {
    return cameraPreview(photo);
  }
  return sharp(photo.bytes, DECODING)
    .autoOrient()
    .withIccProfile('p3')
    .png({ compressionLevel: 1 })
    .toBuffer()
    .catch(() => null);
}

/** The edits in `settings` the engine can show. The rest is what Prism can't show, and metadata. */
function engineSettings({
  color,
  crop,
  curves,
  masks,
  tone,
  vignette,
  whiteBalance,
}: PhotoAdjustments): Partial<RenderPhotoOptions> {
  return { color, crop, curves, masks, tone, vignette, whiteBalance };
}

/** Renders `photo` with its edits, at the size and in the encoding `output` asks for. */
export async function renderWithEngine(
  photo: PhotoToRender,
  output: EngineOutput,
): Promise<RenderedPhoto> {
  const settings = photo.adjustments?.settings;
  const options: RenderPhotoOptions = {
    acceleration: renderAcceleration,
    ...output,
    ...(settings && engineSettings(settings)),
  };
  try {
    return await renderPhoto(asBuffer(photo.bytes), options);
  } catch (error) {
    const copy = await decodableCopy(photo);
    if (!copy) {
      throw error;
    }
    // The camera's preview of a RAW photo already has the camera's white balance, but doesn't say
    // what light that was for. Setting another would correct the colors twice.
    const copyOptions = isRaw(photo.file) ? { ...options, whiteBalance: undefined } : options;
    return renderPhoto(copy, copyOptions);
  }
}
