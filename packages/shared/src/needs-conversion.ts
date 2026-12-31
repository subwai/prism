import { isHeif } from '#heif';
import { isRaw } from '#raw';

/**
 * Whether Prism can show the edits made to the photo `name` in Lightroom, as `@prism/photo-engine`
 * decodes it. HEIF, WebP, AVIF and GIF photos are shown without theirs.
 */
export function canShowEdits(name: string): boolean {
  return isRaw(name) || /\.(?:jpe?g|png|tiff?)$/iu.test(name);
}

/**
 * Whether the window must be shown a converted copy of the photo `name` instead of the file
 * itself. That is true for HEIF, TIFF and RAW photos, which Chromium can't decode, and for a photo
 * with edits Prism can show, which its file only describes. `adjustmentsHash` names those edits;
 * see `PhotoEntry`.
 */
export function needsConversion(name: string, adjustmentsHash?: string | null): boolean {
  const isEdited = adjustmentsHash !== undefined && adjustmentsHash !== null;
  return isHeif(name) || isRaw(name) || /\.tiff?$/iu.test(name) || (isEdited && canShowEdits(name));
}
