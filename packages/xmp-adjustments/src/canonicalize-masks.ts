import type { LocalAdjustments, MaskGroup } from '#mask-types';
import { isNonZeroFinite } from '#xml/rdf';

/** Keeps the mask groups that change pixels: switched on, with a shape and a moved slider. */
export function canonicalizeMasks(
  masks: readonly MaskGroup[] | undefined,
): MaskGroup[] | undefined {
  const activeGroups: MaskGroup[] = [];
  for (const group of masks ?? []) {
    const adjustments = keepMovedSliders(group.adjustments);
    if (
      group.enabled &&
      group.amount > 0 &&
      group.shapes.length > 0 &&
      Object.keys(adjustments).length > 0
    ) {
      activeGroups.push({ ...group, adjustments });
    }
  }
  return activeGroups.length > 0 ? activeGroups : undefined;
}

function keepMovedSliders(adjustments: LocalAdjustments): LocalAdjustments {
  return Object.fromEntries(
    Object.entries(adjustments).filter(([, value]) => isNonZeroFinite(value)),
  );
}
