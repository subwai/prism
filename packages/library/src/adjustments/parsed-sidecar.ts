import type { ParsedAdjustmentsWrite, SidecarMetadata } from '@prism/catalog';
import { parseXmpAdjustments } from '@prism/xmp-adjustments';

/**
 * What the sidecar text `xmpText` says of its photo, as the catalog stores it: the edits, and the
 * rating and keywords. It is stored only while the catalog still lists the sidecar as `sidecar`.
 */
export function parsedSidecarOf(
  sidecar: { [Field in 'sidecarModifiedMs' | 'sidecarSize']: SidecarMetadata[Field] | null } & {
    id: string;
  },
  xmpText: string,
): ParsedAdjustmentsWrite {
  const { adjustments, adjustmentsHash } = parseXmpAdjustments(xmpText, { source: 'sidecar' });
  const hasUnsupported = (adjustments.unsupported?.length ?? 0) > 0;
  const saysAnything =
    adjustmentsHash !== null || hasUnsupported || adjustments.metadata !== undefined;
  return {
    adjustmentsHash,
    adjustmentsJson: saysAnything ? JSON.stringify(adjustments) : null,
    hasUnsupported,
    id: sidecar.id,
    readState: 1,
    sidecarModifiedMs: sidecar.sidecarModifiedMs,
    sidecarSize: sidecar.sidecarSize,
    source: 'sidecar',
  };
}
