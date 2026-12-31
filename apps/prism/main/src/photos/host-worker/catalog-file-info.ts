import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { summarizeAdjustments } from '@prism/media';
import type { AdjustmentsSummary, FileInfoField, FileInfoGroup, PhotoEntry } from '@prism/shared';

function formatShutterSpeed(seconds: number): string {
  if (seconds >= 1) {
    return `${seconds} s`;
  }
  const denominator = Math.round(1 / seconds);
  return denominator > 0 ? `1/${denominator} s` : `${seconds} s`;
}

/** Builds Info panel groups from what the local host catalog already knows about `entry`. */
export function buildCatalogFileInfo(entry: PhotoEntry): FileInfoGroup[] {
  const groups: FileInfoGroup[] = [];
  const fileFields: FileInfoField[] = [{ name: 'Name', value: entry.name }];
  if (entry.metadata) {
    fileFields.push(
      { name: 'Size', value: `${entry.metadata.size.toLocaleString('en-US')} bytes` },
      { name: 'Modified', value: new Date(entry.metadata.modifiedMs).toISOString() },
    );
  }
  if (entry.rating !== undefined) {
    fileFields.push({ name: 'Rating', value: String(entry.rating) });
  }
  groups.push({ fields: fileFields, name: 'File' });

  const { exif } = entry;
  if (!exif) {
    return groups;
  }

  const cameraFields: FileInfoField[] = [];
  if (exif.takenMs !== undefined) {
    cameraFields.push({ name: 'Date Taken', value: new Date(exif.takenMs).toISOString() });
  }
  if (exif.camera) {
    cameraFields.push({ name: 'Camera', value: exif.camera });
  }
  if (exif.lens) {
    cameraFields.push({ name: 'Lens', value: exif.lens });
  }
  if (exif.focalLength !== undefined) {
    cameraFields.push({ name: 'Focal Length', value: `${exif.focalLength} mm` });
  }
  if (exif.aperture !== undefined) {
    cameraFields.push({ name: 'Aperture', value: `f/${exif.aperture}` });
  }
  if (exif.exposureSeconds !== undefined) {
    cameraFields.push({ name: 'Exposure', value: formatShutterSpeed(exif.exposureSeconds) });
  }
  if (exif.iso !== undefined) {
    cameraFields.push({ name: 'ISO', value: String(exif.iso) });
  }
  if (exif.tags && exif.tags.length > 0) {
    cameraFields.push({ name: 'Tags', value: exif.tags.join(', ') });
  }
  if (cameraFields.length > 0) {
    groups.push({ fields: cameraFields, name: 'Camera' });
  }
  return groups;
}

/** The edits made to the photo `entryId` in Lightroom, as this Mac's copy of the catalog has them. */
export async function readCatalogAdjustments(
  catalogStore: HostCatalogStore,
  entryId: string,
): Promise<AdjustmentsSummary | null> {
  const stored = await catalogStore.withCatalog((catalog) =>
    catalog.call('entryAdjustmentsAt', entryId),
  );
  return summarizeAdjustments(stored);
}
