import { sidecarTargetOf, stemOf } from '#indexer/pair-sidecars';
import path from 'node:path';

/**
 * The name a photo's sidecar takes as the photo is renamed, in the style it has now: after the
 * photo's whole name, as `a.CR3.xmp` for `a.CR3`, or after the name without its extension, as
 * `a.xmp`. The sidecar's own extension keeps its spelling.
 */
export function renamedSidecarName({
  newPhotoName,
  photoName,
  sidecarName,
}: {
  newPhotoName: string;
  photoName: string;
  sidecarName: string;
}): string {
  const isNamedAfterWholeName = sidecarTargetOf(sidecarName) === photoName.toLowerCase();
  const target = isNamedAfterWholeName ? newPhotoName : stemOf(newPhotoName);
  return `${target}${path.extname(sidecarName)}`;
}
