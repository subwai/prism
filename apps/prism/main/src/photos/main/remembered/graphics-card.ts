import { rememberedFile } from '#photos/main/remembered/remembered-file';
import { setRenderAccelerationEverywhere } from '#photos/main/sessions';
import { getRenderAcceleration } from '@prism/media';
import { boolean, object, safeParse } from 'valibot';

const GRAPHICS_CARD = object({
  /** Whether the graphics card may render photos' edits, or only the processor. */
  useGpuForPhotoEdits: boolean(),
});

const file = rememberedFile('graphics-card.json', (value) => {
  const result = safeParse(GRAPHICS_CARD, value);
  return result.success ? result.output : undefined;
});

function applyGraphicsCardUse(isUsed: boolean): void {
  setRenderAccelerationEverywhere(isUsed ? 'auto' : 'cpu');
}

/** Whether photos' edits may be rendered on the graphics card, if there is one that can. */
export function usesGraphicsCard(): boolean {
  return getRenderAcceleration() !== 'cpu';
}

/** Goes by what the user last chose, which is to use the graphics card until they say otherwise. */
export async function restoreGraphicsCardUse(): Promise<void> {
  const remembered = await file.read();
  applyGraphicsCardUse(remembered?.useGpuForPhotoEdits ?? true);
}

/** Uses the graphics card for photos' edits from now on, or stops, and remembers it. */
export function changeGraphicsCardUse(isUsed: boolean): Promise<void> {
  applyGraphicsCardUse(isUsed);
  return file.write({ useGpuForPhotoEdits: isUsed });
}
